# Time tracker on Catalyst by Zoho

A time tracker for a small team on Catalyst by Zoho: hours per person and project, with a timer or by hand, a weekly sheet that a manager approves, and a CSV per project for invoicing.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- One running timer per person, also with two browser tabs.
- Entries of one person never overlap.
- An approved week cannot be changed, not even by a change that arrives at the same moment as the approval.
- Days and weeks follow the time zone of each person, including the two days a year when the clocks change.
- Times are saved to the second. Only the export for the invoice rounds.

```
browser                                 the function serves the page itself
   |  x-access-key: one key per person
   v
time_api (functions/)                   Advanced I/O function, Node 24
   |  team.json: projects and rounding
   v
TimePeople, TimeLedger                  Data Store tables
```

People sign in with an access key that you give them. That keeps the example small and lets you try all of it with curl. Read [From access keys to real sign-in](#from-access-keys-to-real-sign-in) before a team relies on it.

## Status

Tested locally with 36 automated tests on Node.js 24. They run the real function and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`).

Also run on a live Catalyst project on 25 December 2026, in the Development environment, with made-up people:

- the race check below, and overlapping calls of start, stop, change, submit and approve inside one function
- whether a new row is visible to the next read at once
- the days and weeks around the clock changes in London and New York, compared with a separate calculation in Python
- every route without a key, with a wrong key and with the key of someone else
- the CSV, with names that look like formulas, against a recount from the rows

[RESULTS.md](RESULTS.md) has the numbers. They are observations from one day, not guarantees. The page was looked at in a browser with the local app, not with the deployed one. The CSV was not opened in Excel or another spreadsheet program. The sign-in described below, the Production environment and long use by a real team were not tested.

`npm run race` checks the main promises on your own deployment.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the app on `http://127.0.0.1:3000` with data in memory. It prints an admin key and the keys of four made-up people.

## Set it up yourself

### 1. Tables

Create two tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`TimePeople`

| Column | Type | Settings |
|---|---|---|
| `person_id` | VarChar, 30 | **Is Unique**, mandatory |
| `person_name` | VarChar, 100 | |
| `person_role` | VarChar, 10 | `member` or `manager` |
| `time_zone` | VarChar, 50 | such as `Europe/London` |
| `key_hash` | VarChar, 64 | **Is Unique**, mandatory |
| `person_state` | VarChar, 10 | `active` or `inactive` |

`TimeLedger`

| Column | Type | Settings |
|---|---|---|
| `entry_key` | VarChar, 50 | **Is Unique**, mandatory. Such as `emma.17` |
| `person_id` | VarChar, 30 | |
| `entry_no` | Int | 1, 2, 3 for each person |
| `row_token` | VarChar, 36 | tells the function which insert was its own |
| `event_kind` | VarChar, 12 | what happened, such as `started`, `added` or `approved` |
| `first_week`, `last_week` | VarChar, 10 | two columns, the Monday of the week |
| `target_no` | Int | the `entry_no` that this row is about |
| `project_id` | VarChar, 30 | |
| `start_ms`, `end_ms` | BigInt | two columns |
| `note_text` | Text | |
| `client_key` | VarChar, 36 | |
| `actor_id` | VarChar, 30 | who did it |
| `created_ms` | BigInt | |

For both tables, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role.

### 2. Projects and rounding

Edit `functions/time_api/team.json`.

- `projects` has an `id`, a `name` and `active` for each project. Set `active` to `false` to close a project. Do not remove it, and do not change its `id`: saved entries point to it.
- `rounding.minutes` is 3, 6, 12, 15, 30 or 60, and `rounding.mode` is `nearest` or `up`. See [Rounding](#rounding).

The function refuses to start if something in this file is wrong, and `npm test` reads the file too.

### 3. Admin key

```bash
npm run key
cp functions/time_api/catalyst-config.example.json functions/time_api/catalyst-config.json
```

Keep the admin key in a password manager. Put the hash into `catalyst-config.json` as `ADMIN_KEY_HASH`. The function never needs the key itself.

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only functions:time_api
```

`init` may reformat `catalyst.json`. The content must stay the same. The app is at `https://YOUR_APP_DOMAIN/server/time_api/`.

### 5. Check it

Do this before real people use the app, because the check leaves rows behind.

```bash
URL=https://YOUR_APP_DOMAIN/server/time_api
ADMIN_KEY=the-key-from-step-3
ADMIN_KEY=$ADMIN_KEY npm run race -- $URL
```

Made-up people start many timers at once, then start and stop at the same moment, then change a week while a manager approves it. It prints `OK` if each person had one timer, nothing overlapped and no approved week changed.

Catalyst can refuse a request with 429 when many run at once. The check counts those apart. If too few requests got through, it prints `NOT PROVEN`: run it again.

The test people stay in the table as inactive, and their few seconds count for your first active project. Delete the rows whose `person_id` starts with `race-` from both tables before you make an invoice.

### 6. People

```bash
curl -H "x-admin-key: $ADMIN_KEY" -H 'Content-Type: application/json' $URL/api/admin/people \
  -d '{"id":"emma","name":"Emma Example","role":"member","zone":"Europe/London"}'
```

The answer has the person's access key. It is shown once, because only its hash is stored. Nobody can approve their own week, so you need two managers if managers track time too.

## API

All paths start with `/server/time_api/api`. Send your key as `x-access-key`.

```bash
KEY=time_...
curl -H "x-access-key: $KEY" -H 'Content-Type: application/json' $URL/api/timer/start \
  -d "{\"project\":\"website\",\"note\":\"Home page\",\"key\":\"$(node -p 'crypto.randomUUID()')\"}"

curl -H "x-access-key: $KEY" "$URL/api/week?week=2027-03-01"

# Before you download the CSV: is "notApproved" empty?
curl -H "x-access-key: $MANAGER_KEY" "$URL/api/projects/website/invoice?from=2027-03-01&to=2027-03-31"
curl -H "x-access-key: $MANAGER_KEY" -o website.csv "$URL/api/projects/website/csv?from=2027-03-01&to=2027-03-31"
```

**The CSV can be incomplete and does not say so.** See [Export for an invoice](#export-for-an-invoice).

| Route | Who | Body or result |
|---|---|---|
| `GET /me`, `GET /timer` | everyone | who you are, your running timer |
| `POST /timer/start` | everyone | `project`, `note`, `key`. 409 `already_running` if a timer runs |
| `POST /timer/stop`, `POST /timer/discard` | everyone | `timer`, the number of the timer you mean |
| `POST /entries` | everyone | `project`, `note`, `day`, `from`, `to`, `key` |
| `POST /entries/NO` | everyone | any of `project`, `note`, or `day` with `from` and `to` |
| `POST /entries/NO/remove` | everyone | `{}` |
| `GET /week?week=MONDAY` | everyone | own sheet with its `revision` |
| `POST /week/submit` | everyone | `week`, `revision` |
| `POST /week/take-back` | everyone, until it is approved | `week` |
| `GET /waiting`, `GET /people?week=MONDAY` | managers | submitted weeks, everyone's total |
| `GET /people/ID/week?week=MONDAY` | managers | the sheet of one person |
| `POST /people/ID/approve` | managers, not for themselves | `week`, `revision` |
| `POST /people/ID/send-back` | managers, not for themselves | `week`, `revision`, `reason` |
| `GET /projects/ID/invoice?from=...&to=...` | managers | the lines, and what is not approved yet |
| `GET /projects/ID/csv?from=...&to=...` | managers | the same lines as a file. Nothing in it says what is missing |

A member's routes have no place for a person ID. They always use the person that the key belongs to.

`key` is a random UUID that you make for each new timer or entry. If you get no answer, send the same request again with the same key and it is saved once.

These need `x-admin-key` instead:

| Route | Body |
|---|---|
| `GET /admin/people` | |
| `POST /admin/people` | `id`, `name`, `role`, `zone` |
| `POST /admin/people/emma` | one or more of `name`, `role`, `active` (true or false), `"newKey":true` |

## How it stays right

"Look whether a timer runs, then start one" lets two tabs start two timers: both look, both see none. The public docs and the SDK show no transactions for Data Store. What it does have is unique columns.

Everything that happens to one person's time is a row in `TimeLedger`, numbered 1, 2, 3 and so on. To change something, the function

1. reads the last number of that person,
2. reads the timer and the weeks it needs, and checks the rules,
3. adds a row with the next number.

`entry_key` contains the number and is unique. If two requests both read number 16, only one of them can add number 17. The other gets `DUPLICATE_VALUE`, reads again and decides again with the new row in view.

Start, stop, changes, submit and approve all go through this one step. So a start and a stop cannot cross, and neither can an approval and a change.

The `revision` is the number of the last row in a week. A manager sends back the one that was on the screen. If the person took the week back and changed it meanwhile, the answer is 409 `week_changed`, and the manager looks again.

Rows are never changed or deleted by the app, so `TimeLedger` is also the history of who did what.

The docs say a unique column will [eliminate duplicate values](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). They do not describe inserts at the same instant, which is why there is a race check. They also do not say that a new row is visible to the next read at once. If the last number were out of date, the insert would be refused and nothing would go wrong. But step 2 has to see every row up to that number. In the live test no read missed a row, see [RESULTS.md](RESULTS.md). A conditional UPDATE is not a lock. Use an insert into a unique column.

## Time zones and clock changes

Start and end are saved as moments, in milliseconds since 1970. The time zone of the person decides which day and which week they belong to.

- An entry over midnight counts on both days. One over the end of a week counts in both weeks, and both must be open to change it.
- When the clocks go forward, that day has 23 hours in most time zones. 00:30 to 03:00 in London is then 1 hour 30 minutes. A time that did not exist, such as 01:30, is refused with `time_missing`.
- When the clocks go back, the day has 25 hours and one hour happens twice. If you type a time from that hour, the answer is `time_twice` and the page asks which one you mean. In the API, send `fromPass` or `toPass` as `first` or `second`.
- `to` as `00:00` means midnight at the end of the day.

The time zone of a person cannot be changed, because the weeks of saved entries depend on it. If someone moves, add them again with a new ID.

## Export for an invoice

**The CSV has approved weeks only, and nothing in the file tells you that hours are missing.** If one person has not submitted a week, the file looks complete and the invoice is too low. So before you download it, or pass it on:

1. Choose the project and the dates on the page and press Show, or call `/invoice`.
2. Look at the box "Not approved, so not in the export" (`notApproved` in the API). It lists each person and week with hours that the CSV does not have.
3. Get those weeks approved, or tell whoever writes the invoice what is missing.
4. Ask whether someone still has a timer running. Its time is in neither list until it is stopped.

Two people with the same name look the same in the CSV, so give them different names.

## Rounding

Sheets show hours, minutes and seconds, without rounding. In the export, all time of one person on one day for one project is added up first, and then this one line is rounded. The total is the sum of the rounded lines, so it matches what a customer can add up on the invoice.

With 15 minutes and `nearest`, two calls of 20 minutes on one day make 40 minutes and give 0.75 hours. Five minutes give 0.00. With `up`, five minutes give 0.25.

The CSV has the exact time next to the rounded hours. Changing the rounding later changes the next export of old weeks too, so keep the file you invoiced from.

## From access keys to real sign-in

An access key is a password that you made for someone. Whoever has it is that person, and you have to hand it over safely and replace it when it leaks. For a real team, change this:

1. Set up [Catalyst Authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/introduction/) and leave public signup off.
2. In `TimePeople`, add a column `user_id` (VarChar, 50, Is Unique) and fill it with the Catalyst user ID of each person. `key_hash` is no longer needed, so remove it from `UNIQUE_COLUMNS` in `lib/store.js` too.
3. Replace `identify()` in `lib/people.js`. Ask Catalyst who is calling with `zcAuth.init(req, { scope: 'user' })` and `getCurrentUser()`, then look the person up by `user_id`. Never take an ID or a role from the request.
4. Replace the key form on the page with a sign-in button.
5. The browser then sends the session by itself. The function accepts only `Content-Type: application/json` for changes, which a plain form on another site cannot send. Check what else your setup needs against cross-site requests.

[catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals) has the code for steps 3 and 4. The rules in `lib/time.js` stay as they are.

## Things that can catch you out

- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The function checks the three columns before its first write and refuses to save anything if one is not unique. The reason is in the function log.
- **Approved is final.** There is no route that opens an approved week again. That includes the rest of a week that was submitted before it was over: nobody can add Friday to a week that was approved on Thursday. The page asks before it submits such a week, the API does not. A manager who finds a mistake later has to correct it on the invoice.
- **Do not edit or delete rows of real people in `TimeLedger`.** The app works everything out from them.
- **A forgotten timer.** After 24 hours a timer can only be discarded. Enter the time by hand then. A week cannot be submitted while a timer from that week or earlier runs.
- **Managers see everyone's hours and notes.** There are no departments. Tell your team who can see what, and check which rules on recording working time apply to you.
- **Many changes for one person at the same second** can end with 503 `busy`. Trying again is safe.
- **The key stays in `sessionStorage`** until the tab is closed. The app sets no cookies of its own, but Catalyst adds a technical one.
- **An export covers at most 62 days.**
- **`LIMIT` counts from 1 in ZCQL.** `LIMIT 1,300` gives the first 300 rows, and 300 is the most you get by default. The function reads page by page.
- **`new Datastore(app)`, always with the app.** Always pass the app to the service class, so calls run with the scope you chose. A test checks it.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json`. Change them there, not only in the console.

## When not to use this

If you need budgets, hourly rates, invoices, a phone app or payroll, use a finished product such as [Zoho Projects](https://www.zoho.com/projects/) or [Zoho Invoice](https://www.zoho.com/invoice/). This example does not know the law on working hours, breaks or overtime. Use it when you want a small tracker you can change, or a pattern for records that must not change after an approval.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors
- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
