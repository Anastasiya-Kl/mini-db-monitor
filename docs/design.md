# Design notes

The details behind the README's "Key decisions" and "Testing" sections. Measurements are in
[verification-notes.md](verification-notes.md).

## Delta and reset logic

The rules are a pure function (`DeltaCalculator`, no database access) with unit tests; the README has the table of
rules. A statement is identified by `(userid, dbid, toplevel, queryid)`: since PG 14 the same `queryid` can have
several independent counter streams (per user, per database, top-level and nested).

- **What a reset loses:** the work between the previous poll and the reset. That interval reads lower than reality,
  which is accepted and documented; it is never a spike and never negative.
- **Mean = Δtotal / Δcalls** per interval (a generated column, so it can't disagree with total / calls).
  `mean_exec_time` from `pg_stat_statements` is the mean since reset and would hide a fresh regression. Execution
  time only: `track_planning` is off, so planning time is always 0.
- **Restart-safe:** the last counters of every statement are stored in `monitoring.statement` in the same
  transaction as the interval rows. After a restart the next poll is a normal delta covering the outage, so nothing
  is lost or counted twice. No counter state is kept in memory; every poll re-reads it.
- **Torn-read guard:** `stats_reset` is read before and after the scan. If it changed, some rows could be from
  before the reset and some from after it, so the poll is skipped; the next one sees the reset.
- **DB clock everywhere:** the poll time is `clock_timestamp()`, read with `stats_reset` just before the scan
  (`now()` would be the transaction start, earlier than the read). `stats_since` and `stats_reset` are database
  timestamps too. The UI computes ages from DB-provided seconds plus `performance.now()`, never the browser's clock.

## Table design

- `statement.id` is a surrogate key: a 64-bit `queryid` loses precision as a JavaScript number, and it is not
  unique on its own anyway.
- Each `query_interval` row carries both bounds (previous poll, this poll), so a long interval after an outage stays
  one honest row with its real duration.
- The primary key `(statement_id, interval_end)` serves one statement's time series and rejects a duplicate write;
  the `interval_end` index serves "last N minutes across all statements".
- Zero-call intervals are not stored; the chart fills those gaps from the poll times.
- `poll.poll_interval_seconds` records the interval each poll ran with, so the UI judges "collector down" by the
  real interval. A partial index on `poll (polled_at) WHERE global_reset` serves "last global reset".

## Which statements are shown

- **Our own queries:** the collector reads only rows whose `userid` is not its own role, in the current database.
  `pg_stat_statements` has no `application_name`.
- **Platform noise:** everything else is collected. The views and the function hide the 12 roles listed in
  `monitoring.hidden_role`: Supabase platform roles, `anon` (which runs this UI's own reads) and the collector.
  Hiding is a presentation choice, so unhiding a role is one `DELETE`.
- **Top-level statements only**, so nested statements don't count twice in the share of DB time.

## Security

- **Collector role:** a dedicated `monitor_collector` with `pg_monitor` and only what one poll needs:
  - SELECT and INSERT on `statement`, with UPDATE limited to its snapshot columns;
  - INSERT only on `query_interval` (so no `RETURNING` or `ON CONFLICT` there);
  - no DELETE anywhere;
  - `statement_timeout = 30s` on the role.

  Its password is set with `\password`, so only a hash reaches the server; the hash still lands in
  `pg_stat_statements` (see "Secrets in query texts" below).
- **Fail-closed API:** anon and authenticated have no rights on the base tables, and objects created later get no
  automatic grant (`003` undoes the assignment script's default privileges). The views (security-definer,
  `security_barrier`) and the one function are granted explicitly.
- **`top_queries`:** `SECURITY DEFINER` with `SET search_path = ''`, EXECUTE revoked from PUBLIC. The window is a
  domain (`CHECK (VALUE IN (5, 15, 60))`), so the public API can't request an unbounded scan.
- **Secrets in query texts:** utility statements keep their literals, so `pg_stat_statements` contained
  `ALTER USER ... PASSWORD` statements with SCRAM verifiers. Four layers handle it:
  1. `SecretRedactor` replaces passwords before anything is written.
  2. A row that still holds a hash is dropped and logged by role and queryid, never by text.
  3. A CHECK on `statement.query` is the backstop.
  4. pgjdbc's `logServerErrorDetail=false` keeps a rejected row out of exception messages.

  The SQL files never contain a verifier-shaped string, since their own text lands in `pg_stat_statements` and the
  CHECK would reject it.

## Collector robustness

- **Fixed delay, not fixed rate:** the next poll starts 15 s after the previous one ends, so polls never overlap or
  bunch up when the database is slow. Measured intervals are ~16 s (15 s + poll time; max 17.6 s). Interval bounds
  are the actual poll timestamps, so a slow poll only makes one interval longer.
- **One transaction per poll:** load state → read → compute → write → commit, rolled back on any error. The
  scheduled task catches `Throwable`, so one failure can't cancel future polls.
- **Timeouts:**
  - Hikari connection timeout 5 s;
  - pgjdbc `socketTimeout` 60 s, so a half-open connection can't block the single poll thread;
  - `statement_timeout` 30 s on the role.

  Shutdown waits up to 10 s for a running poll.
- **Startup check:** `pg_stat_statements` 1.11 or newer with `stats_since`, in schema `extensions`; otherwise exit
  code 2 with one message.

## UI

- **Sorting:** done by the database before the limit. The page fetches 51 rows and shows 50; the 51st only says
  "50+".
- **One clock:** a single 1 s timer drives every "x s ago" (pill, banner, empty state, "last seen"), so they always
  agree.
- **Collector health** uses the collector's own interval: "down" after 3 × `poll_interval_seconds`, at least 60 s.
  A stale answer (hidden tab) shows "Status as of …" in grey, never a false red.
- **Chart:**
  - one bar and one dot per poll interval, never aggregated;
  - an idle interval is 0 calls and a gap in the line (no calls = no mean, never 0);
  - global resets are marked;
  - the tooltip flags long intervals;
  - latency is in µs, ms or s, one unit per axis.
- **Selection** is kept across windows. If the query isn't in the new list, a note says so, and the detail keeps its
  numbers with their window.
- **Auto-refresh** is on by default and pauses the table and chart only. The collector status keeps checking every
  15 s. The window is in the URL (`?window=15`).
- **Requests** time out after 10 s. A refresh never stacks a second request on a running one, and a slow old
  response can't overwrite a newer one (`useAsync`).

## Testing

| Collector (JUnit 5) | Tests | UI (`node --test`) | Tests |
|---|---|---|---|
| `DeltaCalculatorTest` | 16 | `chartData.test.ts` | 29 |
| `SecretRedactorTest` | 18 | `topQueries.test.ts` | 24 |
| `ConfigTest` | 17 | `format.test.ts` | 12 |
| `PgssSupportTest` | 5 | `health.test.ts` | 10 |
| `CollectorTest` | 2 | `layout.test.ts`, `timeWindow.test.ts` | 5 + 5 |
| `MonitoringRepositoryTest` | 2 | `autoRefresh.test.ts`, `errors.test.ts` | 3 + 3 |

- **The delta rules** have one test per rule plus the combinations that matter: a two-poll test, a reset together
  with a first-seen statement, an entry created during the read, and the same `queryid` under different users and
  levels.
- **Testing the tests:** six deliberately broken implementations were each caught by the tests: two in the delta
  rules, two in redaction, one in the collector, one in the repository. Examples: storing the snapshot only for new
  entries; no "total time decreased" check; never dropping rows with a password hash. All six are listed in the
  verification notes.
- **The UI tests cover the pure logic:**
  - sorting and selection;
  - health states;
  - chart shaping and axis labels;
  - formatting;
  - URL handling.

  The components themselves have no tests.

**`db/verify.sql`** holds manual checks in named blocks (run one with `sed`, see its header): `tables`,
`collector-role`, `secret-protection`, `first-poll`, `reconcile`, `restart-and-reset`, `api-views`,
`top-queries-function`, `poll-interval`. `reconcile` checks that the stored deltas add up to the cumulative
counters:
- **5a (exact):** for counters that started after the baseline;
- **5b (a fingerprint that must not change):** for counters that existed at the baseline;
- **5c:** the snapshot against live `pg_stat_statements`;
- **5d:** the interval bounds;
- **5e:** a diagnostic for a 5a mismatch.

### The reconcile finding

After the reset test, 5a reported 1 call (and its time) missing out of 167 statements.
- **Cause:** block 5e showed a read-timing case. The poll time is taken just before the scan, and the entry was
  re-created during the scan: its `stats_since` is 7.6 ms after the poll time. 5a only sums intervals that end after
  `stats_since`, so it skipped the interval holding that call.
- **The collector is right:** that interval holds exactly the missing call, live `pg_stat_statements` matches the
  snapshot, and `entryCreatedDuringTheRead_statsSinceAfterPolledAt_countsInFull` covers the case.
- **5a was left unchanged:** a time tolerance could pick up an interval of the previous counter run, which looks the
  same in stored data, and so hide a real error.
- **The exact fix is a next step:** store each interval's `stats_since` and match on it.
