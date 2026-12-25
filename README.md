# Uptime monitor on Catalyst by Zoho

An uptime monitor and public status page that checks your URLs on a schedule with Catalyst by Zoho Job Scheduling.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Checks up to 100 URLs every 5 minutes and stores each result.
- Opens an incident after 3 failed checks in a row and closes it after 2 good ones. Both numbers can be changed.
- Sends an email when an incident opens and when the site recovers. Changes from the same run go into one email.
- Shows a public status page and the same data as JSON.
- Deletes results after 30 days.

## Status

Tested on 25 December 2026. Commands and answers are in [RESULTS.md](RESULTS.md).

- **Live, in the Development environment:** the deploy, the job on demand and on a schedule, overlapping runs, an incident that opened and closed, the blocked addresses, and the status page.
- **Only locally, with 43 automated tests:** emails, clean-up of old results, crashed runs and lost connections. Many of these tests use the real SDK packages against a small fake Data Store and Mail service.
- **Not tested:** sending a real email, a cron created in the console, and the Production environment.

## How it fits together

```
Cron, every 5 minutes
  |
Job function check_sites --> your sites
  |        |
  |        +--> Catalyst Mail
  |
Data Store: UptimeSites, UptimeResults, UptimeIncidents, UptimeLock
  |
Advanced I/O function uptime_status --> status page and /api/status
```

| File in `functions/check_sites` | What it does |
|---|---|
| `checker.js` | Requests one URL: time limit, redirects, blocked addresses |
| `addresses.js` | Decides which IP addresses are public |
| `monitor.js` | One run: check, save, open and close incidents, email, clean up |
| `store.js` | All SDK calls |

## Quickest way

Clone this repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need a Catalyst project, Node 24 and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

The console and the CLI do different parts:

| Step | Where |
|---|---|
| Create the project | Console |
| Create the four tables and add your sites | Console. The CLI has no command to create tables |
| Verify the mail sender | Console |
| Link the folder and deploy both functions | CLI |
| Alert addresses and limits | `catalyst-config.json`, sent by the CLI on deploy |
| Create the job pool and the cron | Console |

1. In the console, open Data Store and create four tables. The names have to match exactly.

   `UptimeSites`

   | Column | Type | Settings |
   |---|---|---|
   | `site_name` | Var Char, 100 | Is Mandatory. Shown to the public |
   | `site_url` | Var Char, 255 | Is Mandatory, Is Unique |
   | `enabled` | Boolean | |
   | `streak` | Int | Leave empty, the job fills it in |
   | `last_checked_at` | BigInt | Leave empty |

   `UptimeResults`

   | Column | Type |
   |---|---|
   | `site_id` | Var Char, 20 |
   | `is_up` | Boolean |
   | `http_status` | Int |
   | `problem` | Var Char, 20 |
   | `response_ms` | Int |
   | `checked_at` | BigInt |

   `UptimeIncidents`

   | Column | Type | Settings |
   |---|---|---|
   | `open_key` | Var Char, 50 | Is Mandatory, **Is Unique** |
   | `site_id` | Var Char, 20 | |
   | `site_name` | Var Char, 100 | |
   | `cause` | Var Char, 50 | |
   | `opened_at` | BigInt | |
   | `closed_at` | BigInt | |
   | `opened_notified_at` | BigInt | |
   | `closed_notified_at` | BigInt | |

   `UptimeLock`

   | Column | Type | Settings |
   |---|---|---|
   | `lock_name` | Var Char, 20 | Is Mandatory, **Is Unique** |
   | `run_owner` | Var Char, 36 | |
   | `locked_until` | BigInt | |

   Leave the last three tables empty. Times are in milliseconds since 1970.

2. In UptimeSites, add a row for each site: `site_name`, `site_url` with `https://`, and `enabled` set to true.

3. In the console, open Mail and [add and verify a sender](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/cloudscale/mail/send-email/).

4. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```sh
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

5. Copy the config and fill in the addresses.

   ```sh
   cp functions/check_sites/catalyst-config.example.json functions/check_sites/catalyst-config.json
   ```

   | Variable | Meaning |
   |---|---|
   | `ALERT_FROM` | The verified sender |
   | `ALERT_TO` | Up to 10 addresses, with commas between them |
   | `FAILURES_BEFORE_ALERT` | Failed checks in a row that open an incident. Default 3 |
   | `SUCCESSES_BEFORE_RECOVERY` | Good checks in a row that close it. Default 2 |
   | `KEEP_RESULTS_DAYS` | Default 30 |

6. Install, test and deploy.

   ```sh
   npm run setup
   npm test
   catalyst deploy --only functions:check_sites,functions:uptime_status
   ```

7. In the console, open Job Scheduling.

   - Create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `check_sites`.
   - Create a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that runs every 5 minutes and submits a job for `check_sites` to that pool. As a cron expression that is `0/5 * * * *`. Set retries to 0, because the next run comes soon anyway.

8. Open the URL of `uptime_status`, which the console shows on the function's page.

## API

Both addresses are public and need no login.

```sh
URL=YOUR_UPTIME_STATUS_FUNCTION_URL
curl "$URL/"             # status page
curl "$URL/api/status"   # JSON
```

```json
{
  "overall": "down",
  "generated_at": "2026-01-10T12:00:00.000Z",
  "sites": [{ "name": "Shop", "state": "down", "last_checked_at": "2026-01-10T11:58:00.000Z" }],
  "incidents": [{ "site": "Shop", "started_at": "2026-01-10T11:48:00.000Z", "ended_at": null }]
}
```

| State | Meaning |
|---|---|
| `up` | The last check was good and no incident is open |
| `unconfirmed` | The last check failed, but there is no incident yet |
| `down` | An incident is open |
| `unknown` | No check in the last 15 minutes. The monitor itself may have stopped |

`overall` is the worst state of all sites, or `empty` when there are none. The answer can be 30 seconds old.

## What counts as up

A site is up when it answers with a status below 400 within 10 seconds, after at most 3 redirects. The body is not read. The `problem` column says why a check failed: `timeout`, `dns`, `connection`, `tls`, `http_status`, `redirects`, `bad_url` or `blocked`.

`blocked` means that the URL uses a port other than 80, 443, 8080 or 8443, or leads to an address that is not public, such as `localhost`, `10.0.0.1` or `169.254.169.254`. Without this, a URL in the table could make the function call internal addresses. The rule applies to the address that the connection really uses and to every redirect.

## Things that can catch you out

- **The SDK needs Node 22 or later.** With Node 20, `npm install @zcatalyst/auth` installs the old 0.0.4 without an error, because the 1.x packages ask for Node 22. This repo pins the 1.x versions and uses the `node24` stack.
- **Everyone can see the status page.** It shows site names and incident times. It never shows URLs or causes. Do not put anything private in `site_name`.
- **Anyone who can edit UptimeSites decides what is requested.** Keep write permission for app users off on all four tables. Both functions use admin scope, so they do not need it.
- **Two runs at the same time.** Each run first adds a row to UptimeLock. `lock_name` is unique, so only one of several overlapping runs can do that, and the others stop at once. The row stays for 45 seconds after the start of a run, so a duplicate start is skipped too. After a crash, checks can pause for up to 16 minutes until the lease ends.
- **Keep `lock_name` unique.** A conditional UPDATE is not a lock; use an insert into a unique column. Everything about overlapping runs depends on it. It held in the live tests in [RESULTS.md](RESULTS.md), which is an observation and not a guarantee.
- **An email can arrive twice.** It is marked as sent after it was sent, so a crash in between repeats it. The SDK can also send a request again after a connection error.
- **A failed email is tried again** by the next runs, for one day. Until then the job ends as failed, so you can see it in Job Scheduling.
- **A deploy replaces the environment variables** of `check_sites` with the ones in `catalyst-config.json`. Change them there, not only in the console.
- **A 429 counts as a failed check**, like every status from 400 up. A Catalyst function that gets too many requests at once can answer with it.
- **`HEAD` requests to the status page get a 405** from Catalyst before the function runs. If something watches this page, let it use `GET`.
- **If all sites fail together**, the cause may be the network of the monitor. There is one place that checks, not several.
- **The checks come from Catalyst.** A site behind a login, a firewall or bot protection can be up and still fail here.
- Incidents are kept. Only results are deleted, up to 1,000 in each run.
- Create the cron in the console. [Pre-defined crons](https://docs.catalyst.zoho.com/en/job-scheduling/help/cron/key-concepts/) can be moved to Production when you deploy the project there. Crons created from code are not moved.

## When not to use this

- You need checks more often than once a minute. That is the [shortest interval](https://docs.catalyst.zoho.com/en/job-scheduling/help/cron/key-concepts/) of a cron.
- You need checks from several regions, SMS or phone alerts, or an on-call plan.
- You need uptime percentages for a contract. This repo stores the results but does not calculate them.
- The site you watch runs in the same Catalyst project. If the project has a problem, the monitor has it too.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feed-digest](https://github.com/srinathpasupathi/catalyst-feed-digest): read RSS and Atom feeds and make one digest a day
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period
- [catalyst-form-backend](https://github.com/srinathpasupathi/catalyst-form-backend): receive forms from a static site

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
