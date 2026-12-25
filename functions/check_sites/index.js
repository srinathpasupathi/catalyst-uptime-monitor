'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { checkUrl } = require('./checker');
const { readConfig } = require('./config');
const { runChecks } = require('./monitor');
const { createStore, describe } = require('./store');

module.exports = async (jobRequest, context) => {
  try {
    // Admin scope: a scheduled job has no signed-in user.
    const app = await zcAuth.init(context, { scope: 'admin' });
    const summary = await runChecks({
      store: createStore(app),
      check: checkUrl,
      config: readConfig(process.env)
    });
    console.log('Run finished:', JSON.stringify(summary));
    if (summary.errors.length) context.closeWithFailure();
    else context.closeWithSuccess();
  } catch (error) {
    console.error('Run failed:', describe(error));
    context.closeWithFailure();
  }
};
