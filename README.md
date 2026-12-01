# Mini Database Monitor

A small tool that answers "which queries make the database slow, and since when". A Java collector polls
`pg_stat_statements` every 15 s (configurable) and stores per-interval deltas in a `monitoring` schema in the same
database. A React page reads it through supabase-js: the top queries of the last 5, 15 or 60 minutes, sortable by
total time, mean time and calls, and for one query its calls and mean latency per poll interval over the last hour.

![Mini DB Monitor](docs/screenshot.png)

**Scope.** The core is the collector, the delta logic, the table and the chart. The security work grew out of a real
finding: `pg_stat_statements` held password verifiers, which the public key could have read through the
`monitoring` schema. The rest came from checking the tool against the live database.

## How to run

Prerequisites: Java 21, Node.js ≥ 22.18, `psql`, a Supabase project on PostgreSQL 17 (`pg_stat_statements` 1.11).

```bash
cp .env.example .env              # fill in (git-ignored); one file for psql, the collector, load.js and the UI
set -a; source .env; set +a
```

`.env` holds `DATABASE_URL` (Session pooler, as `postgres`), `MONITOR_DB_URL` / `MONITOR_DB_USER` /
`MONITOR_DB_PASSWORD` (the collector), `POLL_INTERVAL_SECONDS` (default 15), and `VITE_SUPABASE_URL` /
`VITE_SUPABASE_PUBLISHABLE_KEY` (the UI). Placeholders such as `<project-ref>` are in `.env.example`.

```bash
# Database, as postgres (first add `monitoring` to Data API > Exposed schemas in the dashboard).
# Every file is re-runnable; re-run the whole sequence, not 000 alone (003 takes back 000's grants).
for f in db/00[0-6]_*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f" || break; done
psql "$DATABASE_URL" -c '\password monitor_collector'    # then put it in .env as MONITOR_DB_PASSWORD

# Collector
(cd collector && ./mvnw -q package)
java -jar collector/target/collector.jar --read-once     # safe check: reads once, logs counts, writes nothing
java -jar collector/target/collector.jar                 # polls until Ctrl+C

# UI and tests
(cd ui && npm install && npm run dev)
(cd collector && ./mvnw -q test)
(cd ui && npm run typecheck && npm test)

# Workload, from the assignment repo's load/ folder: short sessions on the free tier
npm install
node load.js run --minutes 10
node load.js regress      # drops an index
node load.js heal         # puts it back
node load.js reset        # resets pg_stat_statements
```

## Database provider: Supabase

- PostgreSQL 17.12, `pg_stat_statements` 1.11 in schema `extensions`.
- The **Session pooler on port 5432** (IPv4), not the Transaction pooler on 6543, which breaks session-level
  behaviour and prepared statements.
- No backend: supabase-js with the publishable key reads three views and calls one function (`top_queries`). The
  base tables are not readable by anon.
- **PostgreSQL 17 is required:** reset detection uses `stats_since`. The collector checks it at startup and exits
  with code 2 and one message otherwise.

## Key decisions and trade-offs

**Delta and reset rules** (`DeltaCalculator`, a pure, unit-tested function). A statement is
`(userid, dbid, toplevel, queryid)`.

| Situation | How it is detected | What is stored |
|---|---|---|
| First poll ever | no row in `monitoring.poll` | nothing; the counters become the baseline |
| Normal interval | same `stats_since`, counters grew | current − previous |
| First seen, created after the previous poll | `stats_since` > previous poll | the full counters |
| First seen, but older | `stats_since` ≤ previous poll | nothing; baseline (can't tell what is recent) |
| Global reset | `pg_stat_statements_info.stats_reset` changed | the full current counters |
| One entry reset or re-created | its `stats_since` changed | the full current counters |
| Safety net | calls or total time went down | the full current counters |
| No calls | delta calls = 0 | no row |

The mean is Δtotal / Δcalls per interval. Work between the previous poll and a reset is lost: that interval reads
lower, never a spike. The snapshot is stored in the same transaction as the intervals, so a restart loses nothing.
A torn-read guard skips a poll that saw a reset mid-read. Every timestamp comes from the DB clock.

**Tables** (`db/001`, `db/006`):

| Table | Key and indexes | Holds |
|---|---|---|
| `statement` | `id` identity PK; UNIQUE `(userid, dbid, toplevel, queryid)` | role, redacted text, the last counter snapshot |
| `query_interval` | PK `(statement_id, interval_end)`; index on `interval_end` | `interval_start`/`end`, calls, total time, generated mean |
| `poll` | PK `polled_at`; partial index `WHERE global_reset` | `stats_reset`, baseline/reset flags, `poll_interval_seconds` |
| `hidden_role` | PK `rolname` | roles the API hides (a deny-list) |

- **Own queries** are excluded by the collector's role (`userid`). Supabase platform roles are hidden by
  `hidden_role`, and only top-level statements are shown.
- **Security:** a least-privilege collector role, an API limited to reviewed views and one `SECURITY DEFINER`
  function, and password redaction with a CHECK backstop.
- **Fixed delay, not fixed rate:** polls never overlap, and intervals are ~16 s with their real bounds stored.
- **UI:**
  - sorted in the database before the limit (fetch 51, show 50);
  - one clock for every "x s ago";
  - "down" after 3 × the collector's interval (at least 60 s);
  - one bar and dot per poll interval, with gaps where there were no calls.

Details: [docs/design.md](docs/design.md).

## Use cases and how they were verified

| As an on-call engineer, I can… | How verified | Result |
|---|---|---|
| see which query used the most DB time in the last 15 min | `verify.sql` 9c (`top_queries` returns exactly the rows of an independent copy of the window query); manual check in the browser with `load.js run` | The window and totals match; the lock-waiting `UPDATE products` led by total time |
| see that a query got slower, and since when | Manual, twice: `load.js regress`, then `heal` | Run 1: mean from tens of ms to 120-301 ms. Run 2: peaks of 583 and 730 ms, 15-min mean 11.5 → 101 ms, the `DROP INDEX` row tagged DDL. Back near the earlier level after `heal` |
| trust the numbers after a counter reset | `DeltaCalculatorTest` (reset cases); manual `load.js reset`, twice; `verify.sql` 6b | Reset marker, no spike, no negatives; reset interval 3.3 vs ~9 calls/s (run 1), 7.4 vs ~8.2 calls/s (run 2) |
| see a statement that appears for the first time | `DeltaCalculatorTest` (first-seen cases); `verify.sql` 5a | Counted from its first interval; 5a: 27 statements, 0 mismatches before the reset test (after it, see Testing) |
| tell "collector down" from "no queries" | Manual: collector stopped; `health.test.ts` | "Down" after ~60 s at a 15 s interval and ~180 s at 60 s |

![Regression after load.js regress](docs/regression.png)
*Second run: `orders WHERE customer_id = $1` jumps to a 583 ms peak at 18:01, right after `DROP INDEX`.*

All measurements: [docs/verification-notes.md](docs/verification-notes.md).

## Testing

- **Collector:** 60 JUnit tests (DeltaCalculator 16, SecretRedactor 18, Config 17, PgssSupport 5, Collector 2,
  MonitoringRepository 2). Six deliberately broken implementations (delta, redaction, collector and repository code)
  were each caught by the tests.
- **UI:** 91 `node --test` tests of the pure logic: sorting, selection, health, chart shaping, formatting.
- **Database:** `db/verify.sql` holds manual checks in named blocks: access, reconciliation, restart and reset, the
  window function.

After the reset test, `reconcile` 5a reported one call missing. Block 5e showed a read-timing case: the entry was
created during the scan, 7.6 ms after the poll time. The collector is right; the check's exact fix is a next step
([details](docs/design.md#the-reconcile-finding)).

## Known limitations

- **The monitor shares the database it monitors.** On the free tier the workload depletes the Disk IO budget. UI
  requests then take 3-6 s, against 90-150 ms without load, while `top_queries(15)` executes in ~4 ms from cache.
- **A reset loses work:** the work between the previous poll and the reset.
- **Long outages:** after one, the next interval spans the whole outage, so it is not "fully inside" a 15-minute
  window. The top list stays empty or partial until new short intervals arrive (an accepted trade-off).
- **No retention:** intervals and polls grow without limit.
- **One collector instance** is assumed; two would count every interval twice.
- **`postgres` is both the application role and the admin role in this demo,** so our own SQL shows up in the list.
- **PostgreSQL 17 only.**
- **`poll.dealloc`** (evicted entries) is stored but not shown yet.

## AI usage

| Tool | What I used it for |
|---|---|
| Claude Code (in VS Code) | Writing most of the code, migrations and tests, one small step at a time from prompts I wrote. It was not allowed to read `.env`, run `psql` or touch git (`.claude/settings.json` and `CLAUDE.md`); I ran every database command and the collector myself. |
| Claude (chat) | Planning the steps, writing and refining the prompts, and a second review of each step's output. |
| ChatGPT | Mockups for the UI layout. |

I reviewed every change before moving on and checked claims against the real thing: the live database
(`db/verify.sql`), the browser, and the package registry for versions.

**Where the AI was wrong.** The design missed a password leak. Claude Code knew that a plaintext
`ALTER ROLE ... PASSWORD '...'` would land in `pg_stat_statements`, so the collector's password was set with
`\password`, which sends only a hash. That solved half the problem. Because security matters here, right after
setting the password I checked `pg_stat_statements` by hand. It held SCRAM verifiers, recorded under
`supabase_admin`: for `monitor_collector`, for `pgbouncer`, and for `postgres` itself, the database's main
password. Utility statements keep their literals, and Supabase runs password changes as its own role. The plan
would have copied every query text into `monitoring.statement`, and that table was readable through the public
key: `hidden_role` hid `supabase_admin` only in the views, not in the table itself. Anyone with the publishable
key could have read the hash of the `postgres` password.
The fix, before the collector's first poll: `SecretRedactor` replaces passwords before anything is written; a row
that still holds a hash is dropped; a CHECK on `statement.query` is the backstop; the base tables are closed to
the API, which can read only reviewed views and one function; and pgjdbc's `logServerErrorDetail=false` keeps a
rejected row out of exception messages. The lesson for me: the AI reasoned about the case it thought of, and only
a check on real data showed the rest.

A shorter one: I asked Claude Code to hide two table columns on narrow screens. It used `display: none` on the
cells and reported the widths as fine, "calculated from the CSS", with tests green. In the browser the Query column
vanished: the remaining cells slid into the wrong columns. I caught it by looking at the page; the fix hides the
column by width instead, verified with real measurements at six widths.

## What I would do next

- **Retention**, with a separate job that may DELETE.
- **A separate monitoring database**, so the monitor doesn't compete with what it watches.
- **Long windows:** 1- and 5-minute aggregates with a weighted mean.
- **Cache hits and reads per query** (`shared_blks_hit` / `shared_blks_read` deltas).
- **Evictions:** show `dealloc` growth in the UI.
- **Exact reconciliation:** store each interval's counter run (`stats_since`).
- **Integration tests:** Testcontainers (PostgreSQL 17) for the repository writes and the window function.
- **Single-instance guard:** an advisory lock per poll.
- **Utility statements:** a toggle to hide `BEGIN`, `COMMIT`, `SET`.
- **Data fetching:** if the page grew, replace the custom `useAsync` with TanStack Query (`keepPreviousData`,
  `refetchInterval`, caching). For three requests on one page the ~90-line hook is simpler.
