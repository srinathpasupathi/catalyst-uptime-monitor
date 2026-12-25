'use strict';

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { isPublicAddress } = require('./addresses');

const DEFAULTS = {
  timeoutMs: 10_000, // for the whole check, with redirects
  maxRedirects: 3,
  ports: ['', '80', '443', '8080', '8443'],
  isAllowedAddress: isPublicAddress,
  resolve: dns.lookup
};
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

class CheckError extends Error {
  constructor(problem) {
    super(problem);
    this.problem = problem;
  }
}

/** Returns { up, status, problem, ms }. It never throws. */
async function checkUrl(address, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const signal = AbortSignal.timeout(settings.timeoutMs);
  const started = performance.now();
  let status = 0;
  let problem = '';
  try {
    status = await follow(address, settings, signal);
    if (status >= 400) problem = 'http_status';
  } catch (error) {
    problem = signal.aborted ? 'timeout' : problemOf(error);
  }
  return { up: !problem, status, problem, ms: Math.round(performance.now() - started) };
}

async function follow(address, settings, signal) {
  let url = address;
  for (let hop = 0; hop <= settings.maxRedirects; hop++) {
    const target = parseTarget(url, settings);
    const { status, location } = await request(target, settings, signal);
    if (!REDIRECTS.has(status) || !location) return status;
    // The next address goes through the same rules as the first one.
    if (!URL.canParse(location, target)) throw new CheckError('bad_url');
    url = new URL(location, target).href;
  }
  throw new CheckError('redirects');
}

function parseTarget(address, settings) {
  if (!URL.canParse(address)) throw new CheckError('bad_url');
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new CheckError('bad_url');
  }
  if (!settings.ports.includes(url.port)) throw new CheckError('blocked');
  // Node does not call lookup() when the host is already an IP address.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !settings.isAllowedAddress(host)) throw new CheckError('blocked');
  return url;
}

function request(url, settings, signal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method: 'GET',
      agent: false,
      signal,
      lookup: safeLookup(settings),
      headers: { 'user-agent': 'catalyst-uptime-monitor', accept: '*/*' }
    });
    req.on('response', (res) => {
      resolve({ status: res.statusCode, location: res.headers.location });
      res.on('error', () => {});
      res.destroy(); // the status is enough, the body could be endless
    });
    req.on('error', reject);
    req.end();
  });
}

// The check happens on the addresses that the socket then connects to. Checking
// before the request would let a second DNS answer point somewhere else.
function safeLookup(settings) {
  return (hostname, options, callback) => {
    settings.resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!addresses.length || !addresses.every((a) => settings.isAllowedAddress(a.address))) {
        return callback(new CheckError('blocked'));
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

function problemOf(error) {
  if (error.problem) return error.problem;
  const code = String(error.code || '');
  if (code === 'ENOTFOUND' || code.startsWith('EAI_')) return 'dns';
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|EPROTO/.test(code)) return 'tls';
  return 'connection';
}

module.exports = { checkUrl };
