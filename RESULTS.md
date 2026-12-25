# Test results

What happened when this monitor ran on a live Catalyst project.
I work on Catalyst at Zoho. The tests were run with Claude Code. What was not tested is listed at the end.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development |
| Data centre | India (`.in`) |
| Functions | Stack `node24`, 256 MB each. The job pool had 1024 MB |
| Monitored site | A small test function in the same project, whose answer could be switched between 200 and 500 |
| Email | `ALERT_FROM` and `ALERT_TO` were left empty. Nothing was sent |

These are observations from one morning, not guarantees.

## Deploy

```sh
npm run setup
npm test
catalyst deploy --only functions:check_sites,functions:uptime_status
```

```
DEPLOYMENT SUCCESSFUL: uptime_status
DEPLOYMENT SUCCESSFUL: check_sites
```

Tables, job pool, cron and single jobs were created through the Catalyst API here, not by clicking in the console.

## Blocked addresses

One job run with these rows in UptimeSites:

| `site_url` | `problem` |
|---|---|
| `http://169.254.169.254/latest/meta-data/` | `blocked` |
| `http://127.0.0.1:8080/` | `blocked` |
| `http://localhost:8080/` | `blocked` |
| `http://[::1]:8080/` | `blocked` |
| `http://[::ffff:127.0.0.1]/` | `blocked` |
| `http://2130706433/` (127.0.0.1 as one number) | `blocked` |
| `http://10.0.0.1/` | `blocked` |
| The test site on port 9000 | `blocked` |
| The test site, redirecting to `http://169.254.169.254/` | `blocked` |
| The test site, redirecting to `http://localhost:8080/` | `blocked` |
| The test site, redirecting to itself without end | `redirects` |
| The test site, answering after 14 seconds | `timeout`, after 10.0 seconds |
| The test site, redirecting once to a good page | up, 200 |
| The test site | up, 200, 104 ms |

A public DNS name that points to a private address was tested only locally.

## Incident on a schedule

The cron ran every minute for this test, not every 5 minutes. Runs came 60 to 61 seconds apart. The test site was switched to 500 before the first run, and back to 200 after the fourth.

| Run | Answer | What the monitor did |
|---|---|---|
| 1 | 500 | Counted a failure |
| 2 | 500 | Counted a failure |
| 3 | 500 | Opened an incident with the cause `HTTP 500` |
| 4 | 500 | Kept it open |
| 5 | 200 | Kept it open |
| 6 | 429 | Kept it open and counted from the start again |
| 7 | 200 | Kept it open |
| 8 | 200 | Closed it |

The 429 was not planned. Another test sent many requests to the same project at that moment.

```sh
curl "$URL/api/status"
```

```json
{"overall":"up","generated_at":"2026-12-25T03:39:01.507Z","sites":[{"name":"Test target","state":"up","last_checked_at":"2026-12-25T03:38:40.783Z"}],"incidents":[{"site":"Test target","started_at":"2026-12-25T03:33:50.615Z","ended_at":"2026-12-25T03:38:40.848Z"}]}
```

- A second site with an open incident was switched off. The next run closed its incident and marked it so that no email follows.
- With no mail addresses set, a run with unsent news ended as `FAILURE` in Job Scheduling. The checks were saved all the same.
- After the cron was deleted, no more runs came.

## Overlapping runs

A run claims its lease by inserting a row with a unique `lock_name`.

| Test | Result |
|---|---|
| 25 claims at once inside one function, 18 rounds | One winner in each round, and one row left |
| Another claim while the lease was held, 18 times | Refused each time |
| 4 jobs submitted within about 2 seconds, while a run took 10 seconds | One did the checks. The other three stopped after about 0.5 seconds. Each site has one result |

In 4 of the 18 rounds, 1 to 8 of the 25 claims got a 429 from Data Store. They did not win either.

## Status page

| Request | Answer |
|---|---|
| `GET /` and `GET /api/status` | 200, also with no sites set up |
| Another path | 404 |
| `POST /` | 405 |
| `HEAD /` | 405 from Catalyst. The code would allow it, but the request does not get there |

## Not tested

- Sending email
- A cron and job pool created in the console, and the 5 minute expression
- Clean-up of results older than 30 days, and a run that crashes. Both are covered by local tests
- 100 sites in one run
- Production environment and other data centres
