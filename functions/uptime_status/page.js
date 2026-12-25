'use strict';

const HEADLINES = {
  up: 'All sites are up',
  down: 'Some sites are down',
  unknown: 'Some sites have no recent check',
  unconfirmed: 'A check failed and is being confirmed',
  empty: 'No sites are set up yet'
};
const LABELS = { up: 'Up', down: 'Down', unknown: 'No recent check', unconfirmed: 'Confirming a failure' };

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--text:#1c1f23;--soft:#5b626b;--line:#dfe3e8;--up:#17693a;--down:#b3261e;--warn:#7a5200}
@media(prefers-color-scheme:dark){:root{--bg:#15181c;--text:#eceff2;--soft:#a7afb8;--line:#333940;--up:#7fd6a0;--down:#ffa59e;--warn:#f0c674}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:44rem;margin:0 auto;padding:2rem 1rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .25rem}
h2{font-size:1.125rem;margin:2.5rem 0 .5rem}
p{margin:0;color:var(--soft)}
ul{list-style:none;margin:1.5rem 0 0;padding:0;border-top:1px solid var(--line)}
h2+ul{margin-top:0}
li{display:flex;flex-wrap:wrap;gap:.125rem 1rem;justify-content:space-between;padding:.75rem 0;border-bottom:1px solid var(--line)}
li span{overflow-wrap:anywhere}
small{flex-basis:100%;font-size:.875rem;color:var(--soft)}
.state{font-weight:600}
.up{color:var(--up)}.down{color:var(--down)}.unknown,.unconfirmed{color:var(--warn)}
`;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const time = (iso) => `<time datetime="${iso}">${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;

const row = (name, state, label, detail) =>
  `<li><span>${escape(name)}</span><span class="state ${state}">${label}</span><small>${detail}</small></li>`;

function renderPage(status) {
  const sites = status.sites.map((site) =>
    row(site.name, site.state, LABELS[site.state],
      site.last_checked_at ? `Last check ${time(site.last_checked_at)}` : 'Not checked yet'));
  const incidents = status.incidents.map(({ site, started_at: start, ended_at: end }) =>
    row(site, end ? 'up' : 'down', end ? 'Recovered' : 'Ongoing',
      end ? `${time(start)} to ${time(end)}` : `Since ${time(start)}`));
  return layout(HEADLINES[status.overall], `<p>Updated ${time(status.generated_at)}</p>
${sites.length ? `<ul>\n${sites.join('\n')}\n</ul>` : ''}
<h2>Incidents in the last 14 days</h2>
${incidents.length ? `<ul>\n${incidents.join('\n')}\n</ul>` : '<p>None</p>'}`);
}

const renderError = () =>
  layout('Status is not available right now', '<p>Please try again in a minute.</p>');

function layout(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>
<h1>${escape(title)}</h1>
${body}
</main></body>
</html>
`;
}

module.exports = { renderPage, renderError, STYLE };
