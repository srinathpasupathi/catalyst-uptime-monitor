'use strict';

// A small local copy of the Data Store and Mail endpoints that the real SDK
// calls. It answers only the query shapes used in the two store.js files and
// fails on anything else. Values come back in the mixed types that a live
// project returned: ints as strings, booleans as "true" from an insert and as
// true from ZCQL.
const http = require('node:http');

const UNIQUE = { UptimeSites: 'site_url', UptimeResults: null, UptimeIncidents: 'open_key', UptimeLock: 'lock_name' };
const PROJECT = '/baas/v1/project/123';
const HEADERS = {
  'x-zc-projectid': '123',
  'x-zc-project-key': '456',
  'x-zc-project-domain': 'example.invalid',
  'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'admin-token'
};

async function startFakeCatalyst() {
  const tables = Object.fromEntries(Object.keys(UNIQUE).map((name) => [name, []]));
  const fake = { tables, emails: [], requests: [], before: async () => {}, fail: () => null, dropReply: () => false, headers: HEADERS };
  let nextId = 9007199254740993n; // too large for a JavaScript number, on purpose

  fake.add = (table, row) => {
    const column = UNIQUE[table];
    if (column && tables[table].some((old) => String(old[column]) === String(row[column]))) return null;
    const saved = { ...row, ROWID: String(nextId++) };
    tables[table].push(saved);
    return saved;
  };

  const shape = (row, columns, bool) => Object.fromEntries(columns.map((column) => {
    const value = row[column];
    if (value === undefined) return [column, null];
    return [column, typeof value === 'boolean' ? (bool ? value : String(value)) : String(value)];
  }));

  const parse = (text) => (text.startsWith("'") ? text.slice(1, -1) : text === 'true' ? true : BigInt(text));
  const matches = (where) => (row) => where.split(' AND ').every((condition) => {
    const [, column, operator, text] = /^(\w+) (=|<|>) ('[^']*'|true|\d+)$/.exec(condition);
    const wanted = parse(text);
    let value = row[column];
    if (value === undefined || value === null) return false; // as SQL does with NULL
    if (typeof wanted === 'bigint') value = BigInt(value);
    return operator === '=' ? value === wanted : operator === '<' ? value < wanted : value > wanted;
  });

  async function zcql(query) {
    let m = /^SELECT ([\w, ]+) FROM (\w+) WHERE (.+?)(?: ORDER BY (\w+) (ASC|DESC))? LIMIT (\d+)$/.exec(query);
    if (m) {
      const [, columns, table, where, order, way, limit] = m;
      if (Number(limit) > 300) throw new Error('too many rows');
      const rows = tables[table].filter(matches(where));
      if (order) rows.sort((a, b) => Number(BigInt(a[order]) - BigInt(b[order])) * (way === 'ASC' ? 1 : -1));
      return rows.slice(0, Number(limit)).map((row) => ({ [table]: shape(row, columns.split(', '), true) }));
    }
    m = /^DELETE FROM (\w+) WHERE (.+)$/.exec(query);
    if (m) {
      const gone = tables[m[1]].filter(matches(m[2]));
      tables[m[1]] = tables[m[1]].filter((row) => !gone.includes(row));
      return [{ [m[1]]: { DELETED_ROWS_COUNT: gone.length } }];
    }
    m = /^UPDATE (\w+) SET (.+) WHERE (.+)$/.exec(query);
    if (!m) throw new Error(`unexpected ZCQL: ${query}`);
    const [, table, changes, where] = m;
    // The pause makes tests fail if the code uses a conditional UPDATE as a lock.
    const matched = tables[table].filter(matches(where));
    await new Promise((resolve) => setTimeout(resolve, 5));
    return matched.map((row) => {
      for (const change of changes.split(', ')) {
        const [, column, text] = /^(\w+) = ('[^']*'|\d+)$/.exec(change);
        row[column] = text.startsWith("'") ? text.slice(1, -1) : Number(text);
      }
      return { [table]: shape(row, Object.keys(row), true) };
    });
  }

  function answer(method, url, body) {
    if (url.pathname === `${PROJECT}/query`) return zcql(JSON.parse(body).query);
    if (url.pathname === `${PROJECT}/email/send`) {
      const fields = {};
      for (const [, name, value] of body.matchAll(/name="(\w+)"\r\n[^\r]*\r\n\r\n([\s\S]*?)\r\n--/g)) fields[name] = value;
      fake.emails.push(fields);
      return { ...fields, to_email: fields.to_email.split(',') };
    }
    const table = url.pathname.slice(`${PROJECT}/table/`.length, -'/row'.length);
    if (method === 'POST') {
      const rows = JSON.parse(body).map((row) => fake.add(table, row));
      if (rows.includes(null)) throw Object.assign(new Error('duplicate'), { status: 409, code: 'DUPLICATE_VALUE' });
      return rows.map((row) => shape(row, Object.keys(row), false));
    }
    if (method === 'PATCH') {
      return JSON.parse(body).map((change) => {
        const row = tables[table].find((old) => old.ROWID === change.ROWID);
        return shape(Object.assign(row, change), Object.keys(row), false);
      });
    }
    const ids = url.searchParams.get('ids').split(',');
    tables[table] = tables[table].filter((row) => !ids.includes(row.ROWID));
    return ids;
  }

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://fake');
    const seen = { method: req.method, path: url.pathname.replace(PROJECT, ''), body, auth: req.headers.authorization };
    fake.requests.push(seen);
    let status = 200;
    let data;
    try {
      await fake.before(seen);
      const failure = fake.fail(seen);
      if (failure) throw failure;
      data = await answer(req.method, url, body);
    } catch (error) {
      status = error.status || 400;
      data = { error_code: error.code || 'FAKE_ERROR', message: error.message };
    }
    if (fake.dropReply(seen)) return req.socket.destroy(); // done, but the caller cannot know
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return fake;
}

module.exports = { startFakeCatalyst };
