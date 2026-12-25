# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Uptime monitor on Catalyst by Zoho. Two Node functions, four Data Store tables, one cron.

## Layout

- `functions/check_sites`: job function. `index.js` starts it, `monitor.js` has the rules, `checker.js` and `addresses.js` do the requests, `store.js` has all SDK calls.
- `functions/uptime_status`: Advanced I/O function for the public page and `/api/status`. `store.js` has all SDK calls.
- `test/fake-catalyst.js`: local copy of the Data Store and Mail endpoints. It knows only the queries in the two `store.js` files.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:check_sites,functions:uptime_status`. Ask the user first.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, npm installs 0.0.x without an error. Keep the exact 1.x versions and the lockfiles.
- `zcAuth.init(context, { scope: 'admin' })` works in a job function because it reads `context.catalystHeaders`. In Advanced I/O pass `req`. Always give the scope.
- Always pass the app to the service class, so calls run with the scope you chose. That is `new Datastore(app)` and `new Mail(app)`.
- ZCQL is `Datastore.executeZCQLQuery()`. There is no need for `@zcatalyst/zcql`.
- Rows come back as `{ TableName: {...} }`. Int columns are strings. ROWID is too large for a JavaScript number, so keep it as a string.
- A SELECT returns at most 300 rows by default, without a warning when there are more.
- SDK calls have no timeout, and API errors are plain objects, not `Error`.
- The SDK can send a write twice after a connection error. Do not take `DUPLICATE_VALUE` as proof that another run won. Read `run_owner`.
- A conditional UPDATE is not a lock; use an insert into a unique column. The insert of `lock_name` decides which run has the lease.
- ROWID order is not insertion order. Sort by a time column to find the newest row.

## Do not change

- Do not log a whole SDK error. Some contain the request headers with the access token. Use `describe()`.
- Do not check an address before the request instead of in `lookup`. A second DNS answer could differ.
- Do not turn on automatic redirects or a shared agent in `checker.js`.
- Do not mark an email as sent before sending it.
- Do not add `site_url`, `problem` or `cause` to the status function.
- Do not put text into ZCQL. Only `int()` values go in.
- Do not make the lease shorter than 15 minutes, the time a job function can run by default.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
