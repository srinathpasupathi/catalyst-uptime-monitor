'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHandler } = require('../functions/uptime_status/handler');
const { buildStatus, STALE_MS } = require('../functions/uptime_status/status');
const { startFakeCatalyst } = require('./fake-catalyst');

const NOW = Date.UTC(2026, 0, 10, 12);
const site = (id, more = {}) => ({ id, name: `Site ${id}`, streak: 1, lastCheckedAt: NOW - 1000, ...more });

async function serve(t, handler, headers = {}) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return (path = '/', options = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}${path}`, { ...options, headers });
}

test('the state of a site', () => {
  const open = [{ siteId: '1', openedAt: NOW - 5000, closedAt: 0 }];
  const state = (s, incidents = []) => buildStatus({ sites: [s], incidents }, NOW).overall;
  assert.equal(state(site('1')), 'up');
  assert.equal(state(site('1', { streak: -1 })), 'unconfirmed');
  assert.equal(state(site('1', { streak: -3 }), open), 'down');
  assert.equal(state(site('1', { streak: 1 }), open), 'down'); // one success is not a recovery
  assert.equal(state(site('1', { lastCheckedAt: 0, streak: 0 })), 'unknown');
  // When the checks themselves stop, the page must not stay green.
  assert.equal(state(site('1', { lastCheckedAt: NOW - STALE_MS - 1 })), 'unknown');
});

test('the worst state wins, and no sites is not "up"', () => {
  const sites = [site('1'), site('2', { streak: -1 }), site('3', { lastCheckedAt: 0 })];
  assert.equal(buildStatus({ sites, incidents: [] }, NOW).overall, 'unknown');
  assert.equal(buildStatus({ sites: [], incidents: [] }, NOW).overall, 'empty');
});

test('incidents of switched off sites are not shown', () => {
  const incidents = [{ siteId: '9', openedAt: NOW, closedAt: 0 }];
  assert.deepEqual(buildStatus({ sites: [site('1')], incidents }, NOW).incidents, []);
});

test('sites are listed by name', () => {
  const sites = [site('1', { name: 'Shop' }), site('2', { name: 'Blog' })];
  assert.deepEqual(buildStatus({ sites, incidents: [] }, NOW).sites.map((s) => s.name), ['Blog', 'Shop']);
});

test('names are escaped and the page runs no script', async (t) => {
  const sites = [site('1', { name: '<script>alert("x")</script>' })];
  const get = await serve(t, createHandler(async () => ({ sites, incidents: [] }), { now: () => NOW }));
  const response = await get('/');
  const page = await response.text();
  assert.doesNotMatch(page, /<script/i);
  assert.match(page, /&#60;script&#62;/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(response.headers.get('content-type'), /text\/html/);
});

test('visitors share one read, and it is repeated after 30 seconds', async (t) => {
  let reads = 0;
  let time = NOW;
  const load = async () => (reads++, { sites: [], incidents: [] });
  const get = await serve(t, createHandler(load, { now: () => time }));
  await Promise.all([get('/'), get('/api/status'), get('/?x=1')]);
  assert.equal(reads, 1);
  time += 30_000;
  await get('/');
  assert.equal(reads, 2);
});

test('a failed or slow read gives 503 without details and is not cached', async (t) => {
  t.mock.method(console, 'error', () => {});
  const answers = [
    () => Promise.reject({ statusCode: 500, code: 'X', message: 'internal detail' }),
    () => new Promise(() => {}),
    async () => ({ sites: [], incidents: [] })
  ];
  const get = await serve(t, createHandler(() => answers.shift()(), { readTimeoutMs: 50 }));
  for (const path of ['/', '/api/status']) {
    const response = await get(path);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '60');
    assert.doesNotMatch(await response.text(), /internal detail/);
  }
  assert.equal((await get('/')).status, 200);
});

test('other paths and methods', async (t) => {
  const get = await serve(t, createHandler(async () => ({ sites: [], incidents: [] })));
  assert.equal((await get('/admin')).status, 404);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
  const head = await get('/', { method: 'HEAD' });
  assert.deepEqual([head.status, await head.text()], [200, '']);
});

test('the whole function with the real SDK shows no URL and no cause', async (t) => {
  const fake = await startFakeCatalyst();
  t.after(fake.close);
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = fake.url;
  const now = Date.now();
  const add = (name, more) =>
    fake.add('UptimeSites', { site_name: name, site_url: `https://${name}.internal.example`, enabled: true, streak: 1, last_checked_at: now, ...more });
  const shop = add('Shop', { streak: -3 });
  add('Blog');
  add('Hidden', { enabled: false });
  const incident = (key, openedAt, closedAt) => fake.add('UptimeIncidents', {
    open_key: key, site_id: shop.ROWID, site_name: 'Shop', cause: 'HTTP 500', opened_at: openedAt, closed_at: closedAt
  });
  incident('open', now - 60_000, 0);
  incident('closed-1', now - 7_200_000, now - 3_600_000);
  incident('closed-2', now - 31 * 86_400_000, now - 30 * 86_400_000);

  // Catalyst adds these headers to the request before the function sees it.
  const get = await serve(t, require('../functions/uptime_status'), fake.headers);
  const response = await get('/api/status');
  const text = await response.text();
  const status = JSON.parse(text);
  assert.equal(status.overall, 'down');
  assert.deepEqual(status.sites.map((s) => [s.name, s.state]), [['Blog', 'up'], ['Shop', 'down']]);
  assert.deepEqual(status.incidents.map((i) => Boolean(i.ended_at)), [false, true]);
  assert.doesNotMatch(text, /internal\.example|HTTP 500|Hidden/);

  // A later row can have a lower ROWID, so the newest incident is found by time.
  fake.add('UptimeIncidents', { open_key: 'older', site_id: shop.ROWID, opened_at: now - 90_000, closed_at: 0 });
  const { readStatus } = require('../functions/uptime_status/store');
  const { zcAuth } = require('../functions/uptime_status/node_modules/@zcatalyst/auth');
  const app = await zcAuth.init({ headers: fake.headers }, { scope: 'admin' });
  const { incidents } = await readStatus(app, now);
  assert.deepEqual(incidents.map((i) => i.openedAt), [now - 60_000, now - 90_000]);
});
