'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { createHandler } = require('./handler');
const { readStatus } = require('./store');

module.exports = createHandler(async (req, since) => {
  // Admin scope: visitors are not signed in, so there is no user to act as. The
  // queries in store.js are fixed and take nothing from the request.
  const app = await zcAuth.init(req, { scope: 'admin' });
  return readStatus(app, since);
});
