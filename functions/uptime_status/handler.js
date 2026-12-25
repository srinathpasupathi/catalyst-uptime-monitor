'use strict';

const crypto = require('node:crypto');
const { renderPage, renderError, STYLE } = require('./page');
const { buildStatus } = require('./status');

const CACHE_MS = 30_000;
const READ_TIMEOUT_MS = 15_000; // SDK calls have no timeout of their own
const INCIDENTS_MS = 14 * 86_400_000;
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    `default-src 'none'; style-src 'sha256-${crypto.createHash('sha256').update(STYLE).digest('base64')}'; ` +
    "base-uri 'none'; form-action 'none'"
};

/** load(req, since) returns the stored rows. */
function createHandler(load, { now = Date.now, readTimeoutMs = READ_TIMEOUT_MS } = {}) {
  let cached; // { at, data }: data is a promise, so visitors who arrive together share a read

  function read(req) {
    if (cached && now() - cached.at < CACHE_MS) return cached.data;
    const entry = { at: now(), data: withTimeout(load(req, now() - INCIDENTS_MS), readTimeoutMs) };
    cached = entry;
    entry.data.catch(() => {
      if (cached === entry) cached = undefined; // do not keep a failure
    });
    return entry.data;
  }

  return async (req, res) => {
    const path = req.url.split('?')[0];
    const json = path === '/api/status';
    const send = (status, type, body, headers = {}) => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8`, ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (!json && path !== '/' && path !== '') return send(404, 'text/plain', 'Not found');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, 'text/plain', 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    try {
      const status = buildStatus(await read(req), now());
      if (json) send(200, 'application/json', JSON.stringify(status));
      else send(200, 'text/html', renderPage(status));
    } catch (error) {
      // Not the whole error: some SDK errors contain the request headers.
      console.error('Status read failed:', error?.statusCode, error?.code, error?.message);
      const retry = { 'Retry-After': '60' };
      if (json) send(503, 'application/json', '{"error":"unavailable"}', retry);
      else send(503, 'text/html', renderError(), retry);
    }
  };
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { createHandler };
