'use strict';

// The only file in this function that uses the Catalyst SDK. It never reads
// site URLs or error causes, because everything here ends up on a public page.
const { Datastore } = require('@zcatalyst/datastore');

async function readStatus(app, since) {
  if (!Number.isSafeInteger(since) || since < 0) throw new Error('since must be a time');
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  // ROWID does not tell which row is newer, so incidents are ordered by time. The
  // ROWID order of the sites only makes sure that both functions pick the same 100.
  const [sites, open, closed] = await Promise.all([
    datastore.executeZCQLQuery(
      'SELECT ROWID, site_name, streak, last_checked_at FROM UptimeSites ' +
      'WHERE enabled = true ORDER BY ROWID ASC LIMIT 100'),
    datastore.executeZCQLQuery(
      'SELECT site_id, opened_at, closed_at FROM UptimeIncidents ' +
      'WHERE closed_at = 0 ORDER BY opened_at DESC LIMIT 300'),
    datastore.executeZCQLQuery(
      'SELECT site_id, opened_at, closed_at FROM UptimeIncidents ' +
      `WHERE closed_at > ${since} ORDER BY closed_at DESC LIMIT 50`)
  ]);
  return {
    sites: (sites || []).map(({ UptimeSites: row }) => ({
      id: String(row.ROWID),
      name: String(row.site_name || ''),
      streak: Number(row.streak) || 0,
      lastCheckedAt: Number(row.last_checked_at) || 0
    })),
    incidents: [...(open || []), ...(closed || [])].map(({ UptimeIncidents: row }) => ({
      siteId: String(row.site_id),
      openedAt: Number(row.opened_at),
      closedAt: Number(row.closed_at)
    }))
  };
}

module.exports = { readStatus };
