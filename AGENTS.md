# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Time tracker on Catalyst by Zoho. One Advanced I/O function that also serves the page, two Data Store tables.

## Layout

- `functions/time_api/team.json`: projects and rounding
- `functions/time_api/lib/zone.js`: days, weeks and typed times in a time zone, no I/O
- `functions/time_api/lib/ledger.js`: turns rows into entries and the status of a week, no I/O
- `functions/time_api/lib/export.js`, `csv.js`: rounding and the CSV, no I/O
- `functions/time_api/lib/time.js`: use cases. `change()` is the only way to add a row
- `functions/time_api/lib/people.js`: access keys, admin key, list of people
- `functions/time_api/lib/store.js`: the only file with Catalyst SDK calls
- `functions/time_api/lib/app.js`: routes, body parsing, error answers
- `functions/time_api/page/`: the page, put into one HTML answer by `lib/page.js`
- `dev/`: fake Catalyst API, local server, key maker, race check. Never deployed

## Commands

- `npm run setup`: install the function
- `npm test`: 36 tests
- `npm run dev`: local app with made-up people on `http://127.0.0.1:3000`
- `npm run key`: a new admin key and its hash
- `ADMIN_KEY=... npm run race -- URL`: adds test people and entries to a deployment. Ask the user first
- `catalyst deploy --only functions:time_api`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1 and `@zcatalyst/datastore` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node` or Web SDK v4. They have been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `scope` to every `zcAuth.init`, and the app to every service class: `new Datastore(app)`. Always pass the app to the service class, so calls run with the scope you chose.
- `executeZCQLQuery` is a method of `Datastore` and returns rows wrapped as `{ TableName: { ... } }`. Numbers come back as text.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`. Log these fields only. An SDK error can hold request headers.
- The SDK repeats a request after a connection error, so an insert can report a duplicate of itself. Compare `row_token`.
- A missing table and a missing row both give `INVALID_ID`. Do not read it as "not found".
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- ZCQL `=` ignores upper and lower case, unique columns do not. IDs are lower case only for that reason.
- `LIMIT offset,count` counts from 1 and gives at most 300 rows by default. A WHERE has at most five conditions by default. ROWID order is not insertion order.
- ZCQL has no bind parameters here. Only checked values may go into a query, see `store.js`.

## Do not change

- `TimeLedger.entry_key` must stay unique and must contain the person and the next number.
- Rows in `TimeLedger` are added and never updated or deleted.
- In `change()`, read the last number first and everything else after it. The other way round, a row that arrives in between is missed.
- The checks in `decide` functions must run again after a lost race. Do not move them out of `change()`.
- Do not store a total, a status or a "timer is running" flag. `replay()` works them out.
- Round only in `export.js`.
- Never add 24 hours to get the next day. Use `addDays` and `startOfDay`.
- Do not claim a live test in README.md or RESULTS.md unless it ran on a live project.
- Keep the warning in README "Export for an invoice": the CSV does not say which weeks are missing.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
