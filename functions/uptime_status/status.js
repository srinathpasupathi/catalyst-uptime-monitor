'use strict';

const MINUTE = 60_000;
const STALE_MS = 15 * MINUTE; // three runs of the 5 minute schedule

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/** Turns the stored rows into what visitors may see. */
function buildStatus({ sites, incidents }, now) {
  const names = new Map(sites.map((site) => [site.id, site.name]));
  // Incidents of sites that are switched off stay off the public page.
  const visible = incidents.filter((incident) => names.has(incident.siteId));
  const down = new Set(visible.filter((i) => !i.closedAt).map((i) => i.siteId));

  const shown = sites.map((site) => {
    let state = 'up';
    if (now - site.lastCheckedAt > STALE_MS) state = 'unknown';
    else if (down.has(site.id)) state = 'down';
    else if (site.streak < 0) state = 'unconfirmed';
    return { name: site.name, state, last_checked_at: iso(site.lastCheckedAt) };
  });

  shown.sort((a, b) => a.name.localeCompare(b.name));

  const order = ['down', 'unknown', 'unconfirmed', 'up'];
  const worst = order.find((state) => shown.some((site) => site.state === state));

  return {
    overall: worst || 'empty',
    generated_at: iso(now),
    sites: shown,
    incidents: visible.map((incident) => ({
      site: names.get(incident.siteId),
      started_at: iso(incident.openedAt),
      ended_at: iso(incident.closedAt)
    }))
  };
}

module.exports = { buildStatus, STALE_MS };
