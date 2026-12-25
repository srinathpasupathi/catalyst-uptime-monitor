'use strict';

// These tests run the job with the real SDK packages against a local fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const { zcAuth } = require('../functions/check_sites/node_modules/@zcatalyst/auth');
const { runChecks, nextStreak, MAX_SITES, LEASE_MS } = require('../functions/check_sites/monitor');
const { createStore, describe } = require('../functions/check_sites/store');
const { readConfig } = require('../functions/check_sites/config');
const { buildEmail } = require('../functions/check_sites/email');
const { startFakeCatalyst } = require('./fake-catalyst');

const MINUTE = 60_000;
const DAY = 86_400_000;
const ENV = { ALERT_FROM: 'monitor@example.com', ALERT_TO: 'a@example.com, b@example.com' };

async function setUp(t, env = ENV) {
  const fake = await startFakeCatalyst();
  t.after(fake.close);
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = fake.url;
  // A job function gets its credentials in context.catalystHeaders.
  const app = await zcAuth.init({ catalystHeaders: fake.headers }, { scope: 'admin' });
  const world = { fake, time: Date.UTC(2026, 0, 10), down: new Set() };
  world.store = createStore(app);
  world.site = (name, more = {}) =>
    fake.add('UptimeSites', { site_name: name, site_url: `https://${name}.example`, enabled: true, ...more });
  world.check = async (url) => (world.down.has(new URL(url).hostname.split('.')[0])
    ? { up: false, status: 500, problem: 'http_status', ms: 5 }
    : { up: true, status: 200, problem: '', ms: 5 });
  world.run = (more = {}) => runChecks({
    store: world.store, check: world.check, config: readConfig(env), now: () => world.time, ...more
  });
  world.runs = async (count) => {
    let summary;
    for (let i = 0; i < count; i++) {
      world.time += 5 * MINUTE;
      summary = await world.run();
      assert.deepEqual(summary.errors, []);
    }
    return summary;
  };
  return world;
}

test('an incident opens after three failures and closes after two successes', async (t) => {
  const world = await setUp(t);
  const { fake } = world;
  world.site('shop');
  world.site('blog');
  world.down.add('shop');

  await world.runs(2);
  assert.equal(fake.tables.UptimeIncidents.length, 0);
  assert.equal(fake.emails.length, 0);

  await world.runs(1);
  assert.equal(fake.tables.UptimeIncidents.length, 1);
  assert.equal(fake.emails.length, 1);
  assert.equal(fake.emails[0].subject, 'Down: shop');
  assert.equal(fake.emails[0].from_email, 'monitor@example.com');
  assert.equal(fake.emails[0].to_email, 'a@example.com,b@example.com');
  assert.equal(fake.emails[0].html_mode, 'false');
  assert.match(fake.emails[0].content, /Cause: HTTP 500/);

  await world.runs(3); // still down: no second incident or email
  assert.equal(fake.tables.UptimeIncidents.length, 1);
  assert.equal(fake.emails.length, 1);

  world.down.clear();
  await world.runs(1);
  assert.equal(fake.emails.length, 1);
  await world.runs(1);
  assert.equal(fake.emails.length, 2);
  assert.equal(fake.emails[1].subject, 'Recovered: shop');
  assert.match(fake.emails[1].content, /\(25 min\)/);

  world.down.add('shop'); // the same site can fail again
  await world.runs(3);
  assert.equal(fake.tables.UptimeIncidents.length, 2);
  assert.equal(fake.emails.length, 3);
  assert.equal(fake.tables.UptimeResults.length, 22);
  assert.ok(fake.requests.every((request) => request.auth === 'Zoho-oauthtoken admin-token'));
});

test('a single failure between successes never alerts', async (t) => {
  const world = await setUp(t);
  world.site('shop');
  for (let i = 0; i < 4; i++) {
    world.down.add('shop');
    await world.runs(2);
    world.down.clear();
    await world.runs(1);
  }
  assert.equal(world.fake.tables.UptimeIncidents.length, 0);
});

test('nextStreak', () => {
  assert.equal(nextStreak(0, true), 1);
  assert.equal(nextStreak(-5, true), 1);
  assert.equal(nextStreak(5, false), -1);
  assert.equal(nextStreak(-1, false), -2);
});

test('of several runs at the same time only one does the work', async (t) => {
  const world = await setUp(t);
  world.site('shop');
  for (let round = 1; round <= 3; round++) { // from round 2 on, an expired lock row is in the way
    world.time += 5 * MINUTE;
    const all = await Promise.all(Array.from({ length: 20 }, () => world.run()));
    assert.equal(all.filter((summary) => summary.skipped).length, 19);
    assert.equal(world.fake.tables.UptimeResults.length, round);
    assert.equal(world.fake.tables.UptimeLock.length, 1);
  }
});

test('a run that read an expired lock late cannot remove the new one', async (t) => {
  const { store, fake, time } = await setUp(t);
  await store.claimRun('1'.repeat(36), time, 1000);
  const later = time + 2000;
  let second;
  fake.before = async ({ body }) => {
    if (!body.includes('DELETE') || second) return;
    second = store.claimRun('2'.repeat(36), later, 1000); // overtakes while the third run waits
    await second;
  };
  const third = await store.claimRun('3'.repeat(36), later, 1000);
  assert.ok(await second);
  assert.equal(third, null);
  assert.equal(fake.tables.UptimeLock[0].run_owner, '2'.repeat(36));
});

test('a run that starts right after another one is skipped', async (t) => {
  const world = await setUp(t);
  world.site('shop');
  await world.runs(1);
  world.time += 5_000;
  assert.equal((await world.run()).skipped, true);
});

test('a crashed run blocks others only until its lease ends', async (t) => {
  const world = await setUp(t);
  assert.ok(await world.store.claimRun('0'.repeat(36), world.time, LEASE_MS));
  world.time += LEASE_MS - 1;
  assert.equal((await world.run()).skipped, true);
  world.time += 2;
  assert.equal((await world.run()).skipped, undefined);
});

test('a finished run does not release the lease of a newer one', async (t) => {
  const { store, fake, time } = await setUp(t);
  const first = await store.claimRun('1'.repeat(36), time, 1000);
  assert.ok(await store.claimRun('2'.repeat(36), time + 2000, 1000));
  await store.releaseRun(first, 0);
  assert.equal(fake.tables.UptimeLock[0].locked_until, time + 3000);
});

test('the lease is ours when the insert was sent twice', async (t) => {
  const { store, fake, time } = await setUp(t);
  let dropped = false;
  fake.dropReply = ({ path }) => path === '/table/UptimeLock/row' && !dropped && (dropped = true);
  assert.ok(await store.claimRun('1'.repeat(36), time, 1000));
  assert.equal(fake.requests.filter(({ path }) => path === '/table/UptimeLock/row').length, 2);
  assert.equal(fake.tables.UptimeLock.length, 1);
});

test('a failed email is sent by the next run, without losing the incident', async (t) => {
  const world = await setUp(t);
  const { fake } = world;
  world.site('shop', { streak: -2 });
  world.down.add('shop');
  fake.fail = ({ path }) => path === '/email/send' && new Error('sender is not verified');
  const summary = await world.run();
  assert.match(summary.errors[0], /^email: .*sender is not verified/);
  assert.equal(fake.tables.UptimeIncidents.length, 1);
  assert.equal(fake.tables.UptimeLock[0].locked_until, world.time + 45_000);

  fake.fail = () => null;
  await world.runs(1);
  await world.runs(1);
  assert.equal(fake.emails.length, 1);
});

test('missing addresses are reported, and checks still run', async (t) => {
  const world = await setUp(t, {});
  world.site('shop', { streak: -2 });
  world.down.add('shop');
  const summary = await world.run();
  assert.deepEqual(summary.errors, ['email: ALERT_FROM and ALERT_TO are not set']);
  assert.equal(world.fake.tables.UptimeResults.length, 1);
});

test('news older than a day is not emailed', async (t) => {
  const world = await setUp(t);
  world.site('shop', { streak: -2 });
  world.down.add('shop');
  world.fake.fail = ({ path }) => path === '/email/send' && new Error('down');
  await world.run();
  world.fake.fail = () => null;
  world.time += DAY;
  await world.runs(1);
  assert.equal(world.fake.emails.length, 0);
});

test('an incident that a stopped run missed is opened by the next one', async (t) => {
  const world = await setUp(t);
  world.site('shop', { streak: -2 });
  world.down.add('shop');
  world.fake.fail = ({ body }) => body.includes('open_key') && new Error('down');
  await assert.rejects(world.run(), /open incident/);
  assert.equal(world.fake.tables.UptimeLock[0].locked_until, world.time + 45_000); // released all the same
  world.fake.fail = () => null;
  await world.runs(1);
  assert.equal(world.fake.tables.UptimeIncidents.length, 1);
  assert.equal(world.fake.emails.length, 1);
});

test('an open incident of a site that was switched off closes without an email', async (t) => {
  const world = await setUp(t);
  const shop = world.site('shop', { streak: -2 });
  world.down.add('shop');
  await world.run();
  shop.enabled = false;
  await world.runs(2);
  assert.ok(world.fake.tables.UptimeIncidents[0].closed_at > 0);
  assert.equal(world.fake.emails.length, 1);
  assert.equal(world.fake.tables.UptimeResults.length, 1);
});

test('sites over the limit are reported and keep their incidents', async (t) => {
  const world = await setUp(t);
  for (let i = 0; i <= MAX_SITES; i++) world.site(`s${i}`);
  const last = world.fake.tables.UptimeSites.at(-1);
  await world.store.openIncident({ id: last.ROWID, name: 'last' }, 'timeout', world.time);
  const summary = await world.run();
  assert.equal(summary.checked, MAX_SITES);
  assert.match(summary.errors[0], /more than 100 sites/);
  assert.equal(world.fake.tables.UptimeIncidents[0].closed_at, 0);
});

test('checks run ten at a time and stop when the time is over', async (t) => {
  const world = await setUp(t);
  for (let i = 0; i < 40; i++) world.site(`s${i}`);
  let active = 0;
  let most = 0;
  const summary = await world.run({
    check: async () => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      world.time += 10_000;
      return { up: true, status: 200, problem: '', ms: 1 };
    }
  });
  assert.equal(most, 10);
  assert.ok(summary.checked < 40);
  assert.match(summary.errors[0], /no time left for \d+ sites/);
});

test('old results are deleted in batches, new ones stay', async (t) => {
  const world = await setUp(t);
  const add = (count, age) => {
    for (let i = 0; i < count; i++) world.fake.add('UptimeResults', { site_id: '1', checked_at: world.time - age });
  };
  add(1150, 31 * DAY);
  add(5, 29 * DAY);
  assert.equal((await world.run()).deleted, 1000);
  assert.equal((await world.runs(1)).deleted, 150);
  assert.equal(world.fake.tables.UptimeResults.length, 5);
});

test('settings are validated', () => {
  assert.equal(readConfig({}).failuresBeforeAlert, 3);
  assert.equal(readConfig({ FAILURES_BEFORE_ALERT: '5' }).failuresBeforeAlert, 5);
  for (const value of ['0', '-1', '1.5', 'many']) {
    assert.throws(() => readConfig({ FAILURES_BEFORE_ALERT: value }), /FAILURES_BEFORE_ALERT/);
  }
});

test('a site name cannot add mail headers', () => {
  const incident = { siteName: 'shop\r\nBcc: x@example.com', cause: 'dns', openedAt: 0, closedAt: 0 };
  assert.equal(buildEmail([incident], []).subject, 'Down: shop Bcc: x@example.com');
  const many = Array.from({ length: 50 }, () => incident);
  assert.ok(buildEmail(many, []).subject.length <= 150);
});

test('logged errors leave out the credentials that SDK errors carry', async () => {
  const headers = { 'x-zc-admin-cred-token': 'secret-token' };
  const error = await zcAuth.init({ catalystHeaders: headers }, { scope: 'admin' }).catch((e) => e);
  assert.match(JSON.stringify(error), /secret-token/); // this is why describe() exists
  assert.doesNotMatch(describe(error), /secret-token/);
});

test('the job reports success and failure to Catalyst', async (t) => {
  const { fake } = await setUp(t);
  const job = require('../functions/check_sites');
  const run = async (catalystHeaders) => {
    const calls = [];
    await job({}, {
      catalystHeaders,
      closeWithSuccess: () => calls.push('success'),
      closeWithFailure: () => calls.push('failure')
    });
    return calls;
  };
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await run(fake.headers), ['success']);
  assert.deepEqual(await run({}), ['failure']);
});
