'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { checkUrl } = require('../functions/check_sites/checker');
const { isPublicAddress } = require('../functions/check_sites/addresses');

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return String(server.address().port);
}

// Every test server is on localhost, so these tests allow it for one port.
const allow = (port, more = {}) => ({ ports: [port], isAllowedAddress: (a) => a === '127.0.0.1', ...more });
const toLocalhost = (name, options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]);

test('public and non-public addresses', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fc00::1', 'fd00::1',
    'ff02::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1',
    '2001:db8::1', '3fff::1', 'localhost', ''
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('IP addresses in any spelling are blocked without a connection', async () => {
  for (const url of [
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://127.1/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/meta-data/', 'http://0/'
  ]) {
    const result = await checkUrl(url);
    assert.deepEqual([result.up, result.problem], [false, 'blocked'], url);
  }
});

test('a name that points to a private address is blocked', async (t) => {
  let hits = 0;
  const port = await listen(t, http.createServer((req, res) => { hits++; res.end(); }));
  const result = await checkUrl(`http://site.example:${port}/`, { ports: [port], resolve: toLocalhost });
  assert.equal(result.problem, 'blocked');
  assert.equal((await checkUrl(`http://localhost:${port}/`, { ports: [port] })).problem, 'blocked');
  assert.equal(hits, 0);
});

test('one private address among public ones is enough to block', async () => {
  const resolve = (name, options, done) =>
    done(null, [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]);
  assert.equal((await checkUrl('http://site.example/', { resolve })).problem, 'blocked');
});

test('a redirect to a private address is blocked', async (t) => {
  let hits = 0;
  const port = await listen(t, http.createServer((req, res) => {
    hits++;
    res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
  }));
  const options = { ports: [port, ''], isAllowedAddress: (a) => a === '127.0.0.1', resolve: toLocalhost };
  assert.equal((await checkUrl(`http://site.example:${port}/`, options)).problem, 'blocked');
  assert.equal(hits, 1);
});

test('bad URLs and ports', async () => {
  for (const url of ['', 'nonsense', 'ftp://example.com/', 'file:///etc/passwd', 'http://user:pw@example.com/', null]) {
    assert.equal((await checkUrl(url)).problem, 'bad_url', String(url));
  }
  assert.equal((await checkUrl('http://example.com:22/')).problem, 'blocked');
});

test('status codes', async (t) => {
  const port = await listen(t, http.createServer((req, res) => res.writeHead(Number(req.url.slice(1))).end()));
  for (const [status, up] of [[200, true], [204, true], [304, true], [404, false], [500, false], [503, false]]) {
    const result = await checkUrl(`http://127.0.0.1:${port}/${status}`, allow(port));
    assert.deepEqual([result.up, result.status, result.problem], [up, status, up ? '' : 'http_status']);
  }
});

test('follows a few redirects, then gives up', async (t) => {
  const port = await listen(t, http.createServer((req, res) => {
    const left = Number(req.url.slice(1));
    if (left) res.writeHead(301, { location: `/${left - 1}` }).end();
    else res.end('ok');
  }));
  assert.equal((await checkUrl(`http://127.0.0.1:${port}/3`, allow(port))).status, 200);
  assert.equal((await checkUrl(`http://127.0.0.1:${port}/4`, allow(port))).problem, 'redirects');
});

test('a server that never answers is a timeout', async (t) => {
  const port = await listen(t, net.createServer(() => {}));
  const result = await checkUrl(`http://127.0.0.1:${port}/`, allow(port, { timeoutMs: 100 }));
  assert.equal(result.problem, 'timeout');
  assert.ok(result.ms < 2000);
});

test('the time limit covers all redirects together', async (t) => {
  const port = await listen(t, http.createServer((req, res) => {
    setTimeout(() => res.writeHead(302, { location: '/' }).end(), 80);
  }));
  const result = await checkUrl(`http://127.0.0.1:${port}/`, allow(port, { timeoutMs: 150 }));
  assert.equal(result.problem, 'timeout');
});

test('an endless body does not keep the check open', async (t) => {
  let closed;
  const hungUp = new Promise((resolve) => { closed = resolve; });
  const port = await listen(t, http.createServer((req, res) => {
    const timer = setInterval(() => res.write('x'.repeat(1000)), 5);
    res.on('close', () => {
      clearInterval(timer);
      closed(true);
    });
  }));
  const result = await checkUrl(`http://127.0.0.1:${port}/`, allow(port));
  assert.equal(result.up, true);
  const late = new Promise((resolve) => setTimeout(resolve, 1000, false));
  assert.equal(await Promise.race([hungUp, late]), true);
});

test('connection, DNS and TLS problems', async (t) => {
  const closing = await listen(t, net.createServer((socket) => socket.destroy()));
  assert.equal((await checkUrl(`http://127.0.0.1:${closing}/`, allow(closing))).problem, 'connection');
  const plain = await listen(t, http.createServer((req, res) => res.end()));
  assert.equal((await checkUrl(`https://127.0.0.1:${plain}/`, allow(plain))).problem, 'tls');
  const resolve = (name, options, done) => done(Object.assign(new Error('no'), { code: 'ENOTFOUND' }));
  assert.equal((await checkUrl('http://site.example/', { resolve })).problem, 'dns');
});
