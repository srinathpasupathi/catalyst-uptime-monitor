'use strict';

function wholeNumber(env, name, fallback, min, max) {
  const text = (env[name] || '').trim();
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function readConfig(env) {
  return {
    from: (env.ALERT_FROM || '').trim(),
    to: (env.ALERT_TO || '').split(',').map((part) => part.trim()).filter(Boolean),
    failuresBeforeAlert: wholeNumber(env, 'FAILURES_BEFORE_ALERT', 3, 1, 100),
    successesBeforeRecovery: wholeNumber(env, 'SUCCESSES_BEFORE_RECOVERY', 2, 1, 100),
    keepResultsDays: wholeNumber(env, 'KEEP_RESULTS_DAYS', 30, 1, 3650)
  };
}

module.exports = { readConfig };
