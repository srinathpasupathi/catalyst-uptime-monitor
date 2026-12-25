'use strict';

// The only file in this function that uses the Catalyst SDK.
const { Datastore } = require('@zcatalyst/datastore');
const { Mail } = require('@zcatalyst/mail');

const CALL_TIMEOUT_MS = 30_000;

// The SDK rejects with a plain object when Catalyst answers with an error. Some
// SDK errors carry the request headers with the access token in `value`, so only
// the status, code and message are ever logged.
function describe(error) {
  const parts = [error?.statusCode, error?.code, error?.message].filter(Boolean);
  return parts.join(' ') || 'unknown error';
}

// SDK calls have no timeout of their own.
async function call(name, promise) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    throw Object.assign(new Error(`${name}: ${describe(error)}`), { code: error?.code });
  } finally {
    clearTimeout(timer);
  }
}

// Only whole numbers go into ZCQL here. Names and URLs are sent as JSON rows.
function int(value) {
  if (!/^\d{1,19}$/.test(String(value))) throw new Error('expected a whole number');
  return String(value);
}

function createStore(app) {
  // Always pass the app to the service class, so calls run with the scope you
  // chose.
  const datastore = new Datastore(app);
  const mail = new Mail(app);
  const table = (name) => datastore.table(name);

  async function query(name, zcql) {
    const rows = await call(name, datastore.executeZCQLQuery(zcql));
    return (rows || []).map((row) => Object.values(row)[0]);
  }

  async function insertOnce(name, tableName, row) {
    try {
      await call(name, table(tableName).insertRow(row));
    } catch (error) {
      if (error.code !== 'DUPLICATE_VALUE') throw error;
    }
  }

  // SELECT returns at most 300 rows and does not say when there are more.
  const incidents = async (where) =>
    (await query('read incidents',
      'SELECT ROWID, site_id, site_name, cause, opened_at, closed_at FROM UptimeIncidents ' +
      `WHERE ${where} ORDER BY opened_at ASC LIMIT 300`
    )).map((row) => ({
      id: String(row.ROWID),
      siteId: String(row.site_id),
      siteName: row.site_name,
      cause: row.cause || '',
      openedAt: Number(row.opened_at),
      closedAt: Number(row.closed_at)
    }));

  return {
    // Returns the ROWID of our lock row, or null when another run has the lease.
    // Only the insert decides: lock_name is unique, so one row can exist.
    async claimRun(owner, now, leaseMs) {
      const read = async () => (await query('read lock',
        "SELECT ROWID, run_owner, locked_until FROM UptimeLock WHERE lock_name = 'checks' LIMIT 1"))[0];
      const old = await read();
      if (old && Number(old.locked_until) >= now) return null;
      // This deletes the expired row that we read, never a newer one: a new row
      // has another ROWID. It is no problem if another run deleted it first.
      if (old) await query('remove old lock', `DELETE FROM UptimeLock WHERE ROWID = ${int(old.ROWID)}`);
      await insertOnce('create lock', 'UptimeLock', {
        lock_name: 'checks', run_owner: owner, locked_until: now + leaseMs
      });
      // The SDK can send an insert twice after a connection error, and then our own
      // row is the duplicate. So look at who owns the row.
      const row = await read();
      return row?.run_owner === owner ? String(row.ROWID) : null;
    },

    // The row stays until freeAt, so a duplicate run right after this one is skipped.
    async releaseRun(lockId, freeAt) {
      await query('release run', `UPDATE UptimeLock SET locked_until = ${int(freeAt)} WHERE ROWID = ${int(lockId)}`);
    },

    async enabledSites(limit) {
      const rows = await query('read sites',
        'SELECT ROWID, site_name, site_url, streak FROM UptimeSites WHERE enabled = true ' +
        `ORDER BY ROWID ASC LIMIT ${int(limit)}`);
      return rows.map((row) => ({
        id: String(row.ROWID),
        name: row.site_name,
        url: row.site_url,
        streak: Number(row.streak) || 0
      }));
    },

    async saveResults(results) {
      await call('save results', table('UptimeResults').insertRows(results.map((r) => ({
        site_id: r.site.id,
        is_up: r.up,
        http_status: r.status,
        problem: r.problem,
        response_ms: r.ms,
        checked_at: r.checkedAt
      }))));
    },

    async saveStreaks(results) {
      await call('save sites', table('UptimeSites').updateRows(results.map((r) => ({
        ROWID: r.site.id, streak: r.streak, last_checked_at: r.checkedAt
      }))));
    },

    openIncidents: () => incidents('closed_at = 0'),
    unsentOpened: (since) => incidents(`opened_notified_at = 0 AND opened_at > ${int(since)}`),
    unsentClosed: (since) => incidents(`closed_notified_at = 0 AND closed_at > ${int(since)}`),

    // open_key is unique, so a site has at most one open incident. A duplicate
    // means that it is already there, which is what we want.
    openIncident: (site, cause, now) => insertOnce('open incident', 'UptimeIncidents', {
      open_key: `open-${site.id}`,
      site_id: site.id,
      site_name: site.name,
      cause,
      opened_at: now,
      closed_at: 0,
      opened_notified_at: 0,
      closed_notified_at: 0
    }),

    // Changing open_key frees it for the next incident of this site. Only the run
    // with the lease calls this, and nothing depends on who closed the row first.
    async closeIncident(id, now, notify) {
      const quiet = notify ? '' : `, opened_notified_at = ${int(now)}, closed_notified_at = ${int(now)}`;
      await query('close incident',
        `UPDATE UptimeIncidents SET closed_at = ${int(now)}, open_key = 'closed-${int(id)}'${quiet} ` +
        `WHERE ROWID = ${int(id)} AND closed_at = 0`);
    },

    async sendEmail({ from, to, subject, content }) {
      await call('send email', mail.sendMail({
        from_email: from, to_email: to, subject, content, html_mode: false
      }));
    },

    async markSent(opened, closed, now) {
      const rows = new Map();
      for (const { id } of opened) rows.set(id, { ROWID: id, opened_notified_at: now });
      for (const { id } of closed) rows.set(id, { ...rows.get(id), ROWID: id, closed_notified_at: now });
      // One by one: the rows do not all have the same columns.
      for (const row of rows.values()) {
        await call('mark email', table('UptimeIncidents').updateRow(row));
      }
    },

    async deleteResultsBefore(before, limit) {
      const rows = await query('find old results',
        `SELECT ROWID FROM UptimeResults WHERE checked_at < ${int(before)} ORDER BY ROWID ASC LIMIT ${int(limit)}`);
      if (rows.length) {
        await call('delete old results',
          table('UptimeResults').deleteRows(rows.map((row) => String(row.ROWID))));
      }
      return rows.length;
    }
  };
}

module.exports = { createStore, describe };
