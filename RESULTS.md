# Test results

Measured on 25 December 2026 in the Development environment. These are observations from one morning, not guarantees.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Data centre | India |
| Function | Advanced I/O, stack `node24` |
| Packages | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 |
| Tables | The two from the README, no permissions for App User |
| Data | Made up |

The project was shared with other tests at the same time, so the number of 429 answers is only a hint.

Some checks used a separate test function that is not in this repo. It contained the same `lib/` folder.

## Race check

```bash
ADMIN_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/time_api
```

The run with the final code:

```text
Round 1: 20 starts at once: 1 worked, 13 refused, 6 stopped by a limit (429 or 503), 0 other
         start and stop at once: 8 worked, 7 refused, 5 stopped by a limit (429 or 503), 0 other
         approve against change at once: 5 worked, 10 refused, 5 stopped by a limit (429 or 503), 0 other. The week is open
         20 changes after the approval: 0 worked, 16 refused, 4 stopped by a limit (429 or 503), 0 other
Round 2: 20 starts at once: 1 worked, 13 refused, 6 stopped by a limit (429 or 503), 0 other
         start and stop at once: 9 worked, 6 refused, 5 stopped by a limit (429 or 503), 0 other
         approve against change at once: 10 worked, 5 refused, 5 stopped by a limit (429 or 503), 0 other. The week is approved
         20 changes after the approval: 0 worked, 14 refused, 6 stopped by a limit (429 or 503), 0 other
Round 3: 20 starts at once: 1 worked, 14 refused, 5 stopped by a limit (429 or 503), 0 other
         start and stop at once: 10 worked, 4 refused, 6 stopped by a limit (429 or 503), 0 other
         approve against change at once: 10 worked, 6 refused, 4 stopped by a limit (429 or 503), 0 other. The week is approved
         20 changes after the approval: 0 worked, 14 refused, 6 stopped by a limit (429 or 503), 0 other
OK: one timer for each person, no overlap, no change after an approval
```

"Worked" can be more than one for a stop, because a stop or an approval that is sent again gets the same answer.

7 runs with 3 rounds each all ended with `OK`. In the first 3 runs a change nearly always came before the approval, so the timing in the script was changed. In the 12 rounds after that, the approval came first 9 times and a change 3 times.

## Overlapping calls inside one function

20 calls started together with `Promise.all` inside the test function, on the real tables. Afterwards a separate script went through all rows of the person in order and looked for a second timer, an overlap, a gap in the numbers, and any change in a submitted or approved week.

| Calls | Rounds | Result |
|---|---|---|
| 20 starts | 20 | One timer in every round |
| 10 starts and 10 stops of the running timer | 20 | No second timer, no overlap |
| 10 submits and 10 changes | 20 | Submitted first 12 times, changed first 8 times. A submit never covered a change that it had not seen |
| 10 approvals, and 10 calls that take back or change | 20 | Approved first 4 times, taken back first 16 times. No approved week changed |

In these 80 rounds the unique column refused 1,387 inserts, so the calls did meet at the insert. Data Store answered none of the inserts with 429.

## Is a new row visible at once?

The app reads the last number of a person and then the rows. It depends on a saved row being there for the next read. The docs do not describe this, so it was measured on a table of its own. After each insert, the row was read by its unique key and by "last number" (`ORDER BY entry_no DESC LIMIT 1,1`).

| Reads | Rows inserted | Missing by key | Missing by last number |
|---|---|---|---|
| In the same call, one after the other | 600 | 0 | 0 |
| In the same call, both together | 200 | 0 | 0 |
| In the same call, 4 calls writing in parallel | 400 | 0 | 0 |
| In the same call, while 3 others were reading | 300 | 0 | 0 |
| In a second call of the same function | 300 | 0 | 0 |
| In a call of another function, so another process | 300 | 0 | 0 |
| **Total** | **2,100** | **0** | **0** |

The first read came back about 15 ms after the insert was confirmed. A second function call had its answer after about 54 ms, with 45 ms as the fastest.

Three readers also followed a run while it was being written. They read the last number 844 times, and the row with that number was there in the next two queries each time. The last number never went backwards.

## Queries and types

| Check | Result |
|---|---|
| `ORDER BY entry_no DESC LIMIT 1,1` on 12 rows | 12. The numbers sort as numbers, not as text |
| `IN (...)` with `ORDER BY` and `LIMIT 1,2` | The right two of three rows, in order |
| BigInt with `1772323199999`, `9007199254740991` and `9223372036854775807` | Came back exactly, as text |
| 1,300 millisecond values in the visibility test | All came back exactly |
| `getAllColumns()` | `is_unique` is `true` for the three columns from the README |

## Clock changes

Saved start and end, the length of the day and the week, compared with Python's `zoneinfo`:

| Person | Day | Hours | Start and end saved (UTC) |
|---|---|---|---|
| London | 29 March 2026 | 23 | 00:00 to 23:00 |
| London | 25 October 2026 | 25 | 23:00 the day before to 00:00 the day after |
| New York | 8 March 2026 | 23 | 05:00 to 04:00 the day after |
| New York | 1 November 2026 | 25 | 04:00 to 05:00 the day after |

All were equal. The other six days of each of these weeks had 24 hours. A time that did not exist got `time_missing`. A time that happened twice got `time_twice`, and `first` and `second` gave the same moments as `zoneinfo`. 23:00 to 00:00 on a Sunday stayed in the week that ends.

## Who can do what

| Check | Result |
|---|---|
| 21 routes without a key, with a wrong key, and with admin and access key swapped | 401 each time |
| Lists, sheets of others, invoice, CSV, approve and send back with a member's key | 403 |
| Change, remove or stop something of another person by its number | 404 |
| The ID of another person in the query or the body | Ignored. The caller's own data |
| The sheet of that person afterwards | Unchanged |
| A manager approves or sends back the own week | 403 `own_week` |
| Approve with an old revision | 409 |
| Add, change, remove and take back after the approval | 409 `week_approved` |
| The same new entry sent twice with one `key` | One entry |
| Old access key after `newKey` | 401 |

`x-access-key` and `x-admin-key` both reached the function.

## CSV

Header and rows, with names and notes that a spreadsheet could run as formulas:

```text
Content-Type: text/csv;charset=utf-8
Content-Disposition: attachment; filename="website-2026-12-14-to-2026-12-20.csv"

"Date","Person","Project","Time (h:mm:ss)","Hours (rounded)","Notes"
"2026-12-14","'=HYPERLINK(""http://example.test"",""x"")","Website for Example Ltd","1:47:00","1.75","'=1+1 | call @home | line; '=2+2"
"2026-12-14","'-2+3 ""Ann""; '=1+1","Website for Example Ltd","3:52:00","3.75","'-1"
"2026-12-15","'=HYPERLINK(""http://example.test"",""x"")","Website for Example Ltd","0:05:00","0.00",""
"2026-12-16","'@SUM(A1), O'Brien ü 😀","Website for Example Ltd","1:00:00","1.00","'+4""x"""
```

Python's CSV reader and the macOS file preview both showed the right cells. Every line and the totals (6.50 hours rounded, 6:44:00 exact) were equal to a recount from the rows in the table. The file was not opened in Excel or another spreadsheet program.

At that moment two people had hours that were not approved. `/invoice` listed both, the CSV did not mention them. A running timer was in neither. That is why the README has a warning.

## The page

Looked at with the local app in a browser, at desktop width and 375 px, in light and dark: key form, timer, week, entry form with the question about the clock change, approved week, approval and invoice. Start, stop, change and approve were clicked. On the deployed function, only the first screen was opened. Its script ran under the content security policy.

## Changed because of these tests

- The race check gives the approval a fair chance to come first.
- `POST /api/constructor` and similar paths are refused with 404. The earlier code would have answered 500.
- The page asks before it submits a week that is not over.
- The README warns at the export that the CSV can be incomplete.

## Not tested

- The sign-in described in the README
- The Production environment
- Weeks with more than 300 rows on a live project (tested locally)
- A broken connection to Data Store on a live project (tested locally)
