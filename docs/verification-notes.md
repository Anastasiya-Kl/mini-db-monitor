# Verification notes (evidence for the README)

Measured by hand on the real Supabase project (free tier, PostgreSQL 17.12, pg_stat_statements 1.11,
`POLL_INTERVAL_SECONDS=15`). The SQL checks are in `db/verify.sql`, named below by block (e.g. `reconcile`) and
check number (e.g. 5a). All times are UTC unless a section says they are local.

## Unit tests

60 JUnit tests: Config 17, DeltaCalculator 16, SecretRedactor 18, PgssSupport 5, Collector 2, MonitoringRepository 2.
Mutation checks: six deliberately broken implementations (two in the delta rules, two in redaction, one in the
collector, one in the repository), each caught by the tests:

| Broken on purpose | Caught by |
|---|---|
| Snapshot stored only for new entries (so a reset would be counted again on the next poll) | 8 DeltaCalculator tests, including the two-poll test |
| No "total time decreased" reset check | `totalTimeDecreasedWhileCallsGrew_…` |
| Literal regex ignores doubled quotes `''` | 2 SecretRedactor tests |
| Conninfo `password=` rule applied outside string literals | `textWithoutSecret_isUnchanged` (DML would be changed) |
| Rows with a password hash never dropped | `rowWithPasswordHash_isDroppedAndTheRestIsKept` |
| Every snapshot change inserted instead of updating stored rows | `snapshotChanges_splitIntoInserts…` |

## Secrets in pg_stat_statements (blocks `secret-protection`, `first-poll`)

- 003 applied. 3a: the CHECK exists. 3b: both fake hashes (SCRAM, md5) rejected. 3c: four "permission denied" as
  anon. 3d: no base table and no sequence readable by anon/authenticated. 3e: a newly created table is not readable
  by anon/authenticated (fail-closed default privileges).
- `--read-once`: 791 rows (postgres 109, supabase_* ~660, authenticator 16, pgbouncer 3, anon 2), 3 rows redacted,
  0 rows the CHECK would reject, exit 0.
- After the first polls (4a): 0 stored rows match the CHECK's patterns, 3 rows contain `<redacted>`, and 2 rows
  merely mention the prefix `SCRAM-SHA-` (our own migration 003 and verify 3b, which build the pattern with `||`).

## First run (block `first-poll`)

- Baseline poll: 791 rows. Then normal polls every ~16 s (15 s delay + poll time); max gap 17.6 s.
- Intervals per poll: 1 before load.js started, 11 with load running.
- 4b: 0 rows from the collector's own role. 4c: 1 baseline poll, 0 global resets.
- 4d, top 5 by total time over 5 minutes: the lock-waiting `UPDATE products` (mean 5.3 s), the `order_items` seq
  scan (198 ms), the weekly report (320 ms), the idle-in-transaction count, and the PK lookup with the most calls
  (2415).

## Collector restart (blocks `restart-and-reset`, `reconcile`)

Collector stopped with Ctrl+C while load.js kept running, then restarted.

- Clean shutdown (`Shutting down` → `Stopped`).
- First poll after the restart: `normal`, no second baseline.
- 6a: one 124.9 s interval for each of the 13 active statements (the outage plus one poll interval; every interval
  of that poll spans exactly the gap).
- 6b: the PK lookup had 1125 calls in that interval = 9.0 calls/s, the same rate as its 16 s neighbours. Nothing
  lost, no fake spike.
- 5b: fingerprint identical before and after the restart (no interval lost or written twice).

## Global reset (block `restart-and-reset`)

`node load.js reset` (`pg_stat_statements_reset()` as postgres) **works on Supabase**.

- Next poll: 12 rows read, `global reset true`, no torn-read warning, no new baseline.
- 6b: the reset interval had 53 calls at 3.3 calls/s vs ~9/s around it. The work before the reset within that
  interval is lost by design; there is no spike.
- 4c: 1 baseline poll, 1 global reset.

## Reconciliation after restart and reset (block `reconcile`)

- 5a (exact, counters that started after the baseline): 27 statements checked, 0 mismatches in calls or time.
- 5b (baseline statements never reset): 776 statements, 0 calls since baseline, new fingerprint. Expected: the 15
  statements that were active at the reset moved to 5a (791 − 15 = 776), and the ones left were idle.
- 5c: 0 negative differences between live pg_stat_statements and our snapshot.
- 5d: every interval runs from one poll to the next (0 / 0).

### A false mismatch in 5a (the check was wrong, not the collector)

- Symptom: after the global reset test, 5a reported 1 calls and 1 time mismatch out of 167 statements, even with
  the load stopped: `UPDATE products` had 47 calls in its intervals against 48 in its snapshot (one 15.65 s call).
- Cause: `polled_at` is taken just before the pg_stat_statements scan, and the entry was re-created during the scan:
  its `stats_since` is 7.6 ms after that poll. 5a only summed intervals ending after `stats_since`, so it skipped
  the interval holding the run's first call.
- The collector is right: that interval holds exactly the missing call and 15,650 ms, live pg_stat_statements
  matches the snapshot, and nothing was lost or counted twice (also covered by
  `entryCreatedDuringTheRead_statsSinceAfterPolledAt_countsInFull`).
- 5a was left unchanged on purpose. A time tolerance could also pick up an interval of the previous counter run
  (an entry reset just after the scan looks the same in stored data), so it could hide a real error. 5a's comment
  names the limit, and block 5e lists any mismatch with the facts that tell this case from a real bug.
- The exact fix, storing each interval's counter run (`stats_since`) and matching on it, is a next step.

## Story 2 in the browser: "a query got slower, and since when"

Times are the browser's local time, as the UI shows them.

- Before: the mean of `orders WHERE customer_id = $1` was in the single-digit to tens of ms.
- `node load.js regress` at ~22:01 (the table itself showed the `DROP INDEX ...` statement, "10 min ago"): the mean
  jumped to 120–301 ms (peak 301 ms at 22:02:46), and calls per interval dropped.
- `node load.js heal` at ~22:05 (`CREATE INDEX ...`, 4.16 s, "6 min ago"). The load had stopped at 22:02; when it
  resumed at 22:08 the mean was back to ~30 ms (tooltip: 22:10:14–22:10:31, 51 calls, 3 calls/s, 30.8 ms).
- Tooltip on an idle poll: "Calls: 0, Mean: no calls". On a normal one: the interval length, calls/s and mean.

So the chart answered both halves of the story: **which** query (the table, sorted by mean) and **since when**
(the jump in the line at 22:02, and the recovery after the index came back).

## Window function (block `top-queries-function`)

- 9a–9g as expected: SECURITY DEFINER, `search_path=""`, stable, LANGUAGE sql; PUBLIC can't execute it,
  anon and authenticated can; it returns exactly the rows of an independent copy of the 15-minute window query;
  7, 0, −15, 1440 and NULL are refused.
- 9f: the function's generic plan (`$1` for the window) still uses `query_interval_interval_end_idx`.
- 9g: exactly one function in `monitoring` is callable through the API: `top_queries`, for anon and authenticated,
  not PUBLIC.
- Data API: `p_minutes` = 7 and 525600 → HTTP 400 with code 23514 (the domain's CHECK constraint); POST works.
- psql (9e) counted 12/13/15 rows for 5/15/60 minutes; curl seconds later 30/30/32. The difference is the verify
  block's own ~18 statements, run as `postgres` and collected by the next poll (see README, known limitations).

## Slowdown during the test (a real finding, not a collector issue)

After ~30 minutes of load, every query got slower. The tool showed **which** queries and **since when**:

- 6b, from 18:32: `order_items` seq scan 198 → 1115 ms mean, PK lookup 0.6 → 3.3 ms mean.
- Reconciliation still held throughout, so the collector's numbers were right; the database itself was slower.

The **why** came from Supabase Observability (last 60 min):

- CPU IOwait spikes to ~90% at 18:13–18:16 and 18:33–18:38. The second matches the slowdown in 6b from 18:32.
- Memory: ~450 MB RAM in total, 400–480 MB of swap in use, only ~170–200 MB of cache + buffers, "Memory
  commitment 1.1 GB: SEVERE". Disk IO balance 99%, so this is latency, not an exhausted IO budget.
- Data: `order_items` 130 MB + `orders` 50 MB + their indexes ~43 MB ≈ 225 MB, more than fits in the cache.

Conclusion: the working set doesn't fit in RAM on the free-tier instance. The seq scans evict the cache, reads go
to disk under swap pressure, IOwait reaches ~90%, and every query slows down. Next step for the tool: store
per-interval deltas of `shared_blks_hit` / `shared_blks_read`, so it would show cache misses per query itself
(see README, "What I would do next").

## Second run, Dec 1

Same project and workload, measured by hand; times are local.

- **Regression** (`load.js regress`, then `heal`): before, the per-interval mean of `orders WHERE customer_id = $1`
  was ~10-30 ms. After `DROP INDEX` (~18:01): peaks of 583 ms and 730 ms; its 15-minute mean rose from 11.5 ms to
  101 ms. The `DROP INDEX IF EXISTS idx_orders_customer_id` row appeared in the table with the DDL tag. After `heal`
  the mean went back to near the earlier level.
- **Global reset** (`load.js reset`): the collector logged `global reset true` (18 rows read). The chart shows the
  reset marker, no spike and no negative values. 6b: the reset interval had 7.4 calls/s against ~8.2/s around it.
- **Collector down:** stopped with `POLL_INTERVAL_SECONDS=15` → the pill turned "Down" after ~60 s; restarted with
  60, then stopped → "Down" after ~180 s.
- **Speed:** under load the UI requests took 3-6 s (browser Network tab); without load 90-150 ms.
  `EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM monitoring.top_queries(15)`: execution 3.878 ms, planning 0.259 ms,
  shared hit=1056. The time goes to the busy instance, not to the query.
- **Disk IO:** while the workload ran, Supabase emailed that the project "is depleting its Disk IO Budget" (a
  warning; the budget was not exhausted). Compare the first run ("Slowdown during the test" above): the Disk IO
  balance was 99% and the latency came from memory pressure. The longer second run started to deplete the budget.

## Where the AI's expectations were wrong

- Database setup: predicted the shop tables were exposed to anon; they were not.
- Collector skeleton: said `./mvnw -q compile exec:java` would show the app's INFO logs; `-q` sets slf4j-simple's
  log level through a JVM system property, so the app printed nothing. Fixed with a runnable jar.
- First run: predicted `scram_rows = 0` in 4a; it was 2, because 4a used a broader pattern than the CHECK. Fixed so
  the verification uses the CHECK's exact definition.
- Restart and reset: the stated expectations matched the real results.
- Window function: a curl with `select=...&order=total_exec_time_ms.desc` on the RPC returned 42703. For an RPC,
  PostgREST orders over the selected columns, so the sort column must be selected. The UI selects all columns.
