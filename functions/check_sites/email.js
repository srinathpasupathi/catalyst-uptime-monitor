'use strict';

const time = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
// A line break in a site name must not end up in a mail header.
const oneLine = (text) => String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

/** One plain-text email for everything that changed. */
function buildEmail(opened, closed) {
  const names = (list) => list.map((incident) => oneLine(incident.siteName)).join(', ');
  const title = [];
  if (opened.length) title.push(`Down: ${names(opened)}`);
  if (closed.length) title.push(`Recovered: ${names(closed)}`);
  const lines = [];
  for (const incident of opened) {
    lines.push(
      `DOWN ${oneLine(incident.siteName)}`,
      `Since: ${time(incident.openedAt)}`,
      `Cause: ${oneLine(incident.cause)}`,
      ''
    );
  }
  for (const incident of closed) {
    const minutes = Math.max(1, Math.round((incident.closedAt - incident.openedAt) / 60_000));
    lines.push(
      `RECOVERED ${oneLine(incident.siteName)}`,
      `From: ${time(incident.openedAt)}`,
      `To: ${time(incident.closedAt)} (${minutes} min)`,
      ''
    );
  }
  const subject = title.join('. ');
  return {
    subject: subject.length > 150 ? `${subject.slice(0, 147)}...` : subject,
    content: lines.join('\n').trimEnd()
  };
}

module.exports = { buildEmail };
