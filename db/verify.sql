-- Manual verification checks for the monitoring schema, in named blocks (-- >>> name ... -- <<< name). Each block
-- says whether it runs as postgres or as monitor_collector; run one block at a time, for example:
--   sed -n '/^-- >>> reconcile$/,/^-- <<< reconcile$/p' db/verify.sql | psql "$DATABASE_URL" -X

-- =====================================================================================================
-- >>> tables
-- The monitoring tables and the shop schema's exposure. Runs AS postgres.
-- =====================================================================================================

-- 1a. The monitoring tables exist and are owned by postgres.
--     Expected after 003: 4 rows, owner = postgres, every *_select = false, anon_write = false.
--     (Before 003 the *_select columns are true, through 000's default privileges.)
SELECT c.relname                                                     AS table_name,
       pg_get_userbyid(c.relowner)                                   AS owner,
       has_table_privilege('anon',          c.oid, 'SELECT')         AS anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT')         AS authenticated_select,
       has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE')    AS anon_write   -- true if ANY is granted
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'monitoring'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- 1b. Reading the base tables as anon is checked in 3c (secret-protection), one table at a time.

-- 1c. REPORT ONLY: is the shop schema reachable with the publishable key (role anon)?
--     We must not change the shop schema; this only tells us whether it is exposed.
--     A table is readable through the API when anon has SELECT, the schema `public` is exposed (the Supabase
--     default), and RLS is either off or has a policy that lets anon see rows.
--     Catalog checks only: counting order_items as anon could hit anon's statement_timeout.
SELECT c.relname                                                  AS table_name,
       has_table_privilege('anon', c.oid, 'SELECT')               AS anon_select,
       has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE') AS anon_write,
       c.relrowsecurity                                           AS rls_enabled,
       (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count,
       CASE
           WHEN NOT has_table_privilege('anon', c.oid, 'SELECT') THEN 'not readable: no grant'
           WHEN NOT c.relrowsecurity                             THEN 'EXPOSED: anon can read all rows'
           WHEN (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) = 0
                                                                 THEN 'grant, but RLS blocks every row'
           ELSE 'depends on the RLS policies'
       END                                                        AS verdict
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('customers', 'orders', 'order_items', 'products')
ORDER BY c.relname;

-- 1d. Optional: which schemas the Data API exposes, if Supabase stores it as a role setting
--     (it may return no row; then check Dashboard > Data API settings).
SELECT unnest(rolconfig) AS authenticator_setting
FROM pg_roles
WHERE rolname = 'authenticator';

-- <<< tables

-- =====================================================================================================
-- >>> collector-role
-- The collector role's login, attributes and privileges (after 002). Runs AS monitor_collector, logged in through
-- the Session pooler (this also proves the login works); postgres can't SET ROLE to it (PG16+: ADMIN, not SET):
--   sed -n '/^-- >>> collector-role$/,/^-- <<< collector-role$/p' db/verify.sql \
--     | PGPASSWORD="$MONITOR_DB_PASSWORD" psql "${MONITOR_DB_URL#jdbc:}" -U "$MONITOR_DB_USER" -X
-- =====================================================================================================

-- 2a. Who am I, and is the role-level statement_timeout applied?
--     Expected: monitor_collector | monitor_collector | 30s
SELECT current_user, session_user, current_setting('statement_timeout') AS statement_timeout;

-- 2b. Role attributes. Expected: everything false except rolinherit and rolcanlogin.
SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit, rolcanlogin
FROM pg_roles
WHERE rolname = current_user;

-- 2c. Access to pg_stat_statements. Expected: all true.
SELECT has_schema_privilege('extensions', 'USAGE')                          AS extensions_usage,
       has_table_privilege('extensions.pg_stat_statements', 'SELECT')       AS pgss_select,
       has_table_privilege('extensions.pg_stat_statements_info', 'SELECT')  AS pgss_info_select,
       pg_has_role('pg_read_all_stats', 'USAGE')                            AS inherits_read_all_stats;

-- 2d. Other roles' query texts are visible. Expected: insufficient_privilege_rows = 0, other_role_rows > 0.
SELECT count(*)                                                       AS total_rows,
       count(*) FILTER (WHERE query = '<insufficient privilege>')     AS insufficient_privilege_rows,
       count(*) FILTER (WHERE userid <> (SELECT oid FROM pg_roles WHERE rolname = current_user))
                                                                      AS other_role_rows,
       count(DISTINCT userid)                                         AS distinct_roles
FROM extensions.pg_stat_statements;

-- 2e. The columns the collector relies on exist (stats_since is new in pg_stat_statements 1.11).
--     Expected: 7 rows.
SELECT attname
FROM pg_attribute
WHERE attrelid = 'extensions.pg_stat_statements'::regclass
  AND attname IN ('userid', 'dbid', 'toplevel', 'queryid', 'calls', 'total_exec_time', 'stats_since')
  AND NOT attisdropped
ORDER BY attname;

-- 2f. The collector's info query works (same shape as in StatementsReader).
SELECT clock_timestamp() AS polled_at, stats_reset, dealloc
FROM extensions.pg_stat_statements_info;

-- 2g. pg_stat_statements settings (report). track = top|all, track_utility, track_planning (we expect off), max.
--     compute_query_id must not be 'off', or queryid would be NULL.
SELECT name, setting, unit
FROM pg_settings
WHERE name IN ('pg_stat_statements.track', 'pg_stat_statements.track_utility',
               'pg_stat_statements.track_planning', 'pg_stat_statements.max',
               'pg_stat_statements.save', 'compute_query_id')
ORDER BY name;

-- 2h. Privileges on monitoring. Expected:
--     statement:      select, insert, update_some_columns = true; update_whole_table, delete = false
--     query_interval: insert = true; everything else false
--     poll:           select, insert = true; everything else false
--     hidden_role:    all false
SELECT t AS table_name,
       has_table_privilege('monitoring.' || t, 'SELECT')        AS sel,
       has_table_privilege('monitoring.' || t, 'INSERT')        AS ins,
       has_table_privilege('monitoring.' || t, 'UPDATE')        AS update_whole_table,
       has_any_column_privilege('monitoring.' || t, 'UPDATE')   AS update_some_columns,
       has_table_privilege('monitoring.' || t, 'DELETE')        AS del
FROM unnest(ARRAY['statement', 'query_interval', 'poll', 'hidden_role']) AS t
ORDER BY t;

-- 2i. DELETE really is denied. "WHERE false" means nothing could be deleted even if it were allowed;
--     the privilege check still runs. Expected: four "OK" notices and no WARNING.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['statement', 'query_interval', 'poll', 'hidden_role'] LOOP
        BEGIN
            EXECUTE format('DELETE FROM monitoring.%I WHERE false', t);
            RAISE WARNING 'UNEXPECTED: monitor_collector can DELETE from monitoring.%', t;
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'OK: DELETE on monitoring.% is denied', t;
        END;
    END LOOP;
END
$$;

-- 2j. The IDENTITY column works without a sequence grant: insert one fake row, then roll it back.
--     Expected: has_sequence_usage = false, then the INSERT returns an id, then ROLLBACK.
--     (This consumes one sequence value. Harmless: ids may have gaps.)
SELECT has_sequence_privilege(pg_get_serial_sequence('monitoring.statement', 'id'), 'USAGE') AS has_sequence_usage;
BEGIN;
INSERT INTO monitoring.statement (userid, dbid, toplevel, queryid, rolname, query, first_seen_at,
                                  last_calls, last_total_exec_time_ms, last_stats_since, snapshot_at)
VALUES (0, 0, true, 0, 'verify', 'verify', now(), 0, 0, now(), now())
RETURNING id;
ROLLBACK;

-- <<< collector-role

-- =====================================================================================================
-- >>> secret-protection
-- The password-hash CHECK and fail-closed API access (after 003). Runs AS postgres, through psql (it relies on
-- psql going on after an expected ERROR):
--   sed -n '/^-- >>> secret-protection$/,/^-- <<< secret-protection$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- No text in this block may look like a password verifier: DO blocks keep their literals in pg_stat_statements,
-- and the collector's CHECK would then reject our own verification statement. The fake values below are built
-- with || and repeat() for that reason.
-- =====================================================================================================

-- 3a. The tripwire exists. Expected: one row, statement_query_no_password_hash.
SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'monitoring.statement'::regclass
  AND contype = 'c';

-- 3b. The tripwire rejects both verifier formats. Nothing is kept: a rejected INSERT leaves no row, and an
--     unexpected success raises an error, which rolls the row back.
--     Expected: two "OK" notices (scram, md5) and no ERROR.
DO $$
DECLARE
    fake_hash text;
BEGIN
    FOREACH fake_hash IN ARRAY ARRAY['SCRAM-SHA-' || '256$4096:salt$stored:server', 'md5' || repeat('a', 32)] LOOP
        BEGIN
            INSERT INTO monitoring.statement (userid, dbid, toplevel, queryid, rolname, query, first_seen_at,
                                              last_calls, last_total_exec_time_ms, last_stats_since, snapshot_at)
            VALUES (0, 0, true, 0, 'verify', 'x ' || fake_hash, now(), 0, 0, now(), now());
            RAISE EXCEPTION 'UNEXPECTED: the CHECK accepted a fake hash';
        EXCEPTION WHEN check_violation THEN
            RAISE NOTICE 'OK: the CHECK rejected the fake % hash',
                CASE WHEN fake_hash LIKE 'md5%' THEN 'md5' ELSE 'SCRAM' END;
        END;
    END LOOP;
END
$$;

-- 3c. anon really cannot read any base table. Expected: FOUR errors, each
--     "ERROR:  permission denied for table <name>". A row count instead of an error is a FAILURE.
SET ROLE anon;
SELECT count(*) AS anon_read_statement      FROM monitoring.statement;
SELECT count(*) AS anon_read_query_interval FROM monitoring.query_interval;
SELECT count(*) AS anon_read_poll           FROM monitoring.poll;
SELECT count(*) AS anon_read_hidden_role    FROM monitoring.hidden_role;
RESET ROLE;

-- 3d. anon/authenticated may SELECT views only. Lists every relation in monitoring (tables, views, sequences).
--     Expected now: every *_select = false (there are no views until 004).
--     Expected after 004 and 006: *_select = true exactly for the rows with kind = 'v'.
SELECT c.relname,
       c.relkind                                             AS kind,   -- r table, v view, S sequence, i index
       has_table_privilege('anon',          c.oid, 'SELECT') AS anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'monitoring'
  AND c.relkind IN ('r', 'v', 'm', 'S', 'f', 'p')
ORDER BY c.relkind, c.relname;

-- 3e. Fail-closed for the future: a table that postgres creates now is NOT readable by anon/authenticated.
--     This tests the effective default privileges, including any database-wide ones Supabase may have set,
--     which a schema-level REVOKE could not remove. Expected: false | false. Rolled back, nothing is kept.
BEGIN;
CREATE TABLE monitoring.verify_default_privileges (x int);
SELECT has_table_privilege('anon',          'monitoring.verify_default_privileges', 'SELECT') AS anon_select_new_table,
       has_table_privilege('authenticated', 'monitoring.verify_default_privileges', 'SELECT') AS auth_select_new_table;
ROLLBACK;

-- <<< secret-protection

-- =====================================================================================================
-- >>> first-poll
-- Redaction, self-exclusion and poll health, once the collector has written. Runs AS postgres:
--   sed -n '/^-- >>> first-poll$/,/^-- <<< first-poll$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- =====================================================================================================

-- 4a. Redaction ran, and nothing the CHECK would reject was stored (the CHECK makes that impossible; this confirms
--     it). hash_rows uses EXACTLY the CHECK's patterns from 003, built with || the same way.
--     Expected: hash_rows = 0, redacted_rows = 3 (the ALTER USER ... PASSWORD statements; --read-once also said 3).
--     scram_prefix_mentions is informational: texts that merely MENTION the prefix. Expected 2: our own 003
--     ADD CONSTRAINT and the verify 3b DO block, which split the pattern with || and so are not verifiers. Any
--     other row there deserves a look (it passed the CHECK, so it is not a verifier either).
--     (A SELECT's literals are replaced by $1 in pg_stat_statements, so this query's own patterns are not stored.)
SELECT count(*)                                                        AS statement_rows,
       count(*) FILTER (WHERE strpos(query, 'SCRAM-SHA-' || '256$') > 0
                           OR query ~ ('md5' || '[0-9a-f]{32}'))       AS hash_rows,
       count(*) FILTER (WHERE query LIKE '%<redacted>%')               AS redacted_rows,
       count(*) FILTER (WHERE query LIKE '%SCRAM-SHA-%')               AS scram_prefix_mentions
FROM monitoring.statement;

-- 4b. The collector's own statements are not collected. Expected: 0.
SELECT count(*) AS collector_rows
FROM monitoring.statement
WHERE userid = (SELECT oid FROM pg_roles WHERE rolname = 'monitor_collector');

-- 4c. Poll health. Expected: baseline_polls = 1 (only the very first poll), global_reset_polls = 0 unless a reset
--     happened, seconds_since_last_poll below POLL_INTERVAL_SECONDS + a few seconds while the collector runs, and
--     max_gap_seconds close to the interval unless the collector was stopped for a while.
SELECT count(*)                                                    AS polls,
       count(*) FILTER (WHERE is_baseline)                         AS baseline_polls,
       count(*) FILTER (WHERE global_reset)                        AS global_reset_polls,
       min(polled_at)                                              AS first_poll,
       max(polled_at)                                              AS last_poll,
       round(extract(epoch FROM now() - max(polled_at))::numeric, 1) AS seconds_since_last_poll,
       sum(intervals_written)                                      AS intervals_written,
       (SELECT round(max(extract(epoch FROM gap))::numeric, 1)
        FROM (SELECT polled_at - lag(polled_at) OVER (ORDER BY polled_at) AS gap FROM monitoring.poll) g)
                                                                   AS max_gap_seconds
FROM monitoring.poll;

-- 4d. Sanity of the data while load.js runs: top 5 by total time over the last 5 minutes, without hidden roles.
--     Expected: shop queries run by postgres (the weekly report and the order-total queries near the top).
SELECT s.rolname,
       left(regexp_replace(s.query, '\s+', ' ', 'g'), 80)          AS query,
       sum(i.calls)                                                AS calls,
       round(sum(i.total_exec_time_ms)::numeric, 1)                AS total_ms,
       round((sum(i.total_exec_time_ms) / sum(i.calls))::numeric, 3) AS mean_ms
FROM monitoring.query_interval i
JOIN monitoring.statement s ON s.id = i.statement_id
WHERE i.interval_start >= now() - interval '5 minutes'
  AND s.rolname NOT IN (SELECT rolname FROM monitoring.hidden_role)
GROUP BY s.id, s.rolname, s.query
ORDER BY total_ms DESC
LIMIT 5;

-- <<< first-poll

-- =====================================================================================================
-- >>> reconcile
-- Do the stored interval deltas add up to the cumulative counters? Runs AS postgres:
--   sed -n '/^-- >>> reconcile$/,/^-- <<< reconcile$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- The baseline counters are not stored, so two populations are checked differently:
--   5a  counters that STARTED after the baseline poll (new statements, and any reset/re-created entry,
--       including after a global reset): they began at zero while we watched, so the sum must be EXACT.
--   5b  statements present at the baseline and never reset: last_calls - SUM(calls) is their baseline value,
--       unknown but constant, so it must not change between runs.
--   5c  the snapshot against live pg_stat_statements (the source of truth).
--   5d  interval bounds: every interval runs from one poll to the next poll, without gaps or overlaps.
--   5e  diagnostic for 5a: lists the mismatched statements and shows whether a mismatch is the read-timing case.
-- =====================================================================================================

-- 5a. EXACT check. For every statement whose current stats_since is after the baseline poll, the intervals that
--     end after that stats_since must add up to its snapshot: the first of them holds the full counters (rule 2 or
--     rule 3), every later one a difference (rule 4), so the sum telescopes to last_calls.
--     Expected: statements_checked > 0 (at least the queries you ran yourself since the baseline), every
--     *_mismatches = 0. time uses a relative tolerance for floating-point sums.
--     Known limit: a rare false mismatch of 1-2 calls when an entry is created or reset during a poll's read. Its
--     stats_since is then a few ms after polled_at (taken just before the scan), so its first interval ends before
--     it, and stored data can't tell which counter run that interval belongs to. Run 5e to confirm this case.
WITH checked AS (
    SELECT s.id,
           s.last_calls,
           s.last_total_exec_time_ms,
           coalesce(sum(i.calls), 0)              AS interval_calls,
           coalesce(sum(i.total_exec_time_ms), 0) AS interval_ms
    FROM monitoring.statement s
    LEFT JOIN monitoring.query_interval i
           ON i.statement_id = s.id
          AND i.interval_end > s.last_stats_since
    WHERE s.last_stats_since > (SELECT min(polled_at) FROM monitoring.poll WHERE is_baseline)
    GROUP BY s.id
)
SELECT count(*)                                                                  AS statements_checked,
       count(*) FILTER (WHERE interval_calls <> last_calls)                      AS calls_mismatches,
       count(*) FILTER (WHERE abs(interval_ms - last_total_exec_time_ms)
                              > 1e-6 * greatest(last_total_exec_time_ms, 1))    AS time_mismatches,
       coalesce(max(abs(interval_calls - last_calls)), 0)                        AS max_calls_diff
FROM checked;

-- 5b. INVARIANT check for statements present at the baseline and never reset since. For them
--     last_calls - SUM(calls) is exactly the counter value at the baseline poll: unknown to us, but it can never
--     change. If a poll advanced the snapshot without writing the matching interval (lost) or wrote an interval
--     twice (double count), it would change.
--     Run it twice, a minute apart, and before/after the restart scenario. Expected: same `statements` and same
--     `fingerprint` every time, while calls_since_baseline grows; negative_baselines = 0.
--     (`statements` can drop if a statement is reset in between: it then moves to 5a. Calls only: they are
--     integers, so the fingerprint is exact; float totals could differ in the last bit.)
WITH present AS (
    SELECT s.id,
           s.last_calls - coalesce(sum(i.calls), 0) AS implied_baseline_calls,
           coalesce(sum(i.calls), 0)                AS counted_calls
    FROM monitoring.statement s
    LEFT JOIN monitoring.query_interval i ON i.statement_id = s.id
    WHERE s.first_seen_at    =  (SELECT min(polled_at) FROM monitoring.poll WHERE is_baseline)
      AND s.last_stats_since <= (SELECT min(polled_at) FROM monitoring.poll WHERE is_baseline)
    GROUP BY s.id
)
SELECT count(*)                                              AS statements,
       count(*) FILTER (WHERE implied_baseline_calls < 0)    AS negative_baselines,
       sum(counted_calls)                                    AS calls_since_baseline,
       md5(string_agg(id || ':' || implied_baseline_calls, ',' ORDER BY id)) AS fingerprint
FROM present;

-- 5c. Snapshot vs live pg_stat_statements, for stored statements whose live entry still has the same stats_since.
--     pending = what ran since our last poll. Expected: negative = 0 always. With load.js stopped and one more
--     poll done, pending_statements is 0 or only the few statements you ran yourself in between.
SELECT count(*)                                                   AS compared,
       count(*) FILTER (WHERE p.calls < s.last_calls)             AS negative,
       count(*) FILTER (WHERE p.calls > s.last_calls)             AS pending_statements,
       coalesce(sum(p.calls - s.last_calls), 0)                   AS pending_calls,
       (SELECT count(*)
        FROM monitoring.statement s2
        JOIN extensions.pg_stat_statements p2
          ON (p2.userid, p2.dbid, p2.toplevel, p2.queryid) = (s2.userid, s2.dbid, s2.toplevel, s2.queryid)
        WHERE p2.stats_since <> s2.last_stats_since)              AS reset_since_last_poll
FROM monitoring.statement s
JOIN extensions.pg_stat_statements p
  ON (p.userid, p.dbid, p.toplevel, p.queryid) = (s.userid, s.dbid, s.toplevel, s.queryid)
WHERE p.stats_since = s.last_stats_since;

-- 5d. Interval bounds = (previous poll, this poll). Expected: end_not_a_poll = 0, start_not_previous_poll = 0.
--     (A skipped poll, torn read or failure, writes no poll row, so the next interval still starts at the last
--     poll that was written: still consistent.)
SELECT count(*)                                                                  AS intervals,
       count(*) FILTER (WHERE p.polled_at IS NULL)                               AS end_not_a_poll,
       count(*) FILTER (WHERE p.previous_polled_at IS DISTINCT FROM i.interval_start) AS start_not_previous_poll
FROM monitoring.query_interval i
LEFT JOIN (SELECT polled_at, lag(polled_at) OVER (ORDER BY polled_at) AS previous_polled_at
           FROM monitoring.poll) p
       ON p.polled_at = i.interval_end;

-- 5e. Diagnostic for a 5a mismatch: one row per mismatched statement (same population and tolerance as 5a).
--     Read-timing case (expected, nothing lost or double-counted): stored_interval_calls < snapshot_calls,
--     ms_after_that_poll is a few ms up to a few hundred, and calls_in_interval_ending_there (with missing_ms) is
--     exactly the gap. Anything else is a real bug: stored > snapshot (double count), a gap that interval doesn't
--     explain (lost delta), or pgss_calls < snapshot_calls with the same stats_since. Text is the redacted copy.
WITH baseline AS (
    SELECT min(polled_at) AS at FROM monitoring.poll WHERE is_baseline
), checked AS (
    SELECT s.id, s.userid, s.dbid, s.toplevel, s.queryid, s.rolname,
           left(s.query, 80)                                                           AS query_80,
           s.first_seen_at, s.last_stats_since, s.last_calls, s.last_total_exec_time_ms,
           coalesce(sum(i.calls) FILTER (WHERE i.interval_end > s.last_stats_since), 0)
                                                                                       AS interval_calls_checked,
           coalesce(sum(i.total_exec_time_ms) FILTER (WHERE i.interval_end > s.last_stats_since), 0)
                                                                                       AS interval_ms_checked,
           coalesce(sum(i.calls), 0)                                                   AS interval_calls_all
    FROM monitoring.statement s
    LEFT JOIN monitoring.query_interval i ON i.statement_id = s.id
    WHERE s.last_stats_since > (SELECT at FROM baseline)
    GROUP BY s.id
)
SELECT c.rolname,
       c.toplevel,
       c.query_80,
       c.interval_calls_checked                                              AS stored_interval_calls,
       c.last_calls                                                          AS snapshot_calls,
       p.calls                                                               AS pgss_calls,
       c.last_stats_since                                                    AS stored_stats_since,
       p.stats_since                                                         AS pgss_stats_since,
       c.first_seen_at,
       prev.polled_at                                                        AS poll_before_stats_since,
       round(extract(epoch FROM c.last_stats_since - prev.polled_at) * 1000, 1) AS ms_after_that_poll,
       edge.calls                                                            AS calls_in_interval_ending_there,
       c.interval_calls_all,
       round((c.last_total_exec_time_ms - c.interval_ms_checked)::numeric, 3) AS missing_ms,
       (SELECT max(polled_at) FROM monitoring.poll)                          AS last_poll
FROM checked c
LEFT JOIN LATERAL (SELECT max(polled_at) AS polled_at
                   FROM monitoring.poll
                   WHERE polled_at < c.last_stats_since) prev ON true
LEFT JOIN monitoring.query_interval edge
       ON edge.statement_id = c.id AND edge.interval_end = prev.polled_at
LEFT JOIN extensions.pg_stat_statements p
       ON (p.userid, p.dbid, p.toplevel, p.queryid) = (c.userid, c.dbid, c.toplevel, c.queryid)
WHERE c.interval_calls_checked <> c.last_calls
   OR abs(c.interval_ms_checked - c.last_total_exec_time_ms) > 1e-6 * greatest(c.last_total_exec_time_ms, 1)
ORDER BY c.id;

-- <<< reconcile

-- =====================================================================================================
-- >>> restart-and-reset
-- What a collector restart and a global reset look like in the stored intervals. Runs AS postgres:
--   sed -n '/^-- >>> restart-and-reset$/,/^-- <<< restart-and-reset$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- =====================================================================================================

-- 6a. Notable polls: the baseline, global resets, and gaps over 30 s (collector stopped; assumes
--     POLL_INTERVAL_SECONDS = 15). For each: how many intervals it wrote and how long they were.
--     Expected after the restart scenario: one row with is_baseline = false, gap_seconds ~ 75, and
--     min_interval_seconds = max_interval_seconds = gap_seconds (every interval spans the whole outage).
WITH p AS (
    SELECT polled_at, is_baseline, global_reset,
           polled_at - lag(polled_at) OVER (ORDER BY polled_at) AS gap
    FROM monitoring.poll
)
SELECT p.polled_at,
       p.is_baseline,
       p.global_reset,
       round(extract(epoch FROM p.gap)::numeric, 1)                                AS gap_seconds,
       count(i.statement_id)                                                       AS intervals,
       round(extract(epoch FROM min(i.interval_end - i.interval_start))::numeric, 1) AS min_interval_seconds,
       round(extract(epoch FROM max(i.interval_end - i.interval_start))::numeric, 1) AS max_interval_seconds
FROM p
LEFT JOIN monitoring.query_interval i ON i.interval_end = p.polled_at
WHERE p.is_baseline OR p.global_reset OR p.gap > interval '30 seconds'
GROUP BY p.polled_at, p.is_baseline, p.global_reset, p.gap
ORDER BY p.polled_at;

-- 6b. The busiest statement of the last 15 minutes, its last 10 intervals. calls_per_second shows whether an
--     interval is a real change in traffic or just a longer/shorter interval.
--     Expected after a restart: one row of ~75 s with ~5x the calls of its neighbours, but a similar
--     calls_per_second (nothing lost, no fake spike). After a global reset: the reset interval has FEWER calls than
--     its neighbours (the part before the reset is lost by design), never a spike.
WITH busiest AS (
    SELECT statement_id
    FROM monitoring.query_interval
    WHERE interval_end >= now() - interval '15 minutes'
    GROUP BY statement_id
    ORDER BY sum(calls) DESC
    LIMIT 1
)
SELECT i.interval_start,
       i.interval_end,
       round(extract(epoch FROM i.interval_end - i.interval_start)::numeric, 1)          AS seconds,
       i.calls,
       round(i.calls / extract(epoch FROM i.interval_end - i.interval_start), 1)         AS calls_per_second,
       round(i.mean_exec_time_ms::numeric, 3)                                             AS mean_ms
FROM monitoring.query_interval i
WHERE i.statement_id = (SELECT statement_id FROM busiest)
ORDER BY i.interval_end DESC
LIMIT 10;

-- <<< restart-and-reset

-- =====================================================================================================
-- >>> api-views
-- The UI views (after 004 and 006): access, hidden-role filtering and index use. Runs AS postgres, through psql
-- (7b relies on psql going on after an error):
--   sed -n '/^-- >>> api-views$/,/^-- <<< api-views$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- The end-to-end check as anon through the Data API is a curl request with the publishable key.
-- =====================================================================================================

-- 7a. Every relation in monitoring with its options and anon/authenticated access.
--     Expected: the 3 views with kind v, owner postgres, options {security_barrier=true,security_invoker=false}
--     and *_select = true; every other relation (tables, sequence) *_select = false.
SELECT c.relname,
       c.relkind                                             AS kind,
       pg_get_userbyid(c.relowner)                           AS owner,
       c.reloptions                                          AS options,
       has_table_privilege('anon',          c.oid, 'SELECT') AS anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'monitoring'
  AND c.relkind IN ('r', 'v', 'm', 'S', 'f', 'p')
ORDER BY c.relkind DESC, c.relname;

-- 7b. As anon: every view (and top_queries) returns rows, every base table is refused.
--     Expected: four counts (top_queries(15) > 0 only if load ran in the last 15 min; collector_status = 1),
--     then FOUR "ERROR: permission denied for table ...".
SET ROLE anon;
SELECT 'top_queries(15)' AS view_name, count(*) AS row_count FROM monitoring.top_queries(15)
UNION ALL SELECT 'statement_intervals_1h', count(*) FROM monitoring.statement_intervals_1h
UNION ALL SELECT 'poll_times_1h',          count(*) FROM monitoring.poll_times_1h
UNION ALL SELECT 'collector_status',       count(*) FROM monitoring.collector_status;
SELECT count(*) AS anon_read_statement      FROM monitoring.statement;
SELECT count(*) AS anon_read_query_interval FROM monitoring.query_interval;
SELECT count(*) AS anon_read_poll           FROM monitoring.poll;
SELECT count(*) AS anon_read_hidden_role    FROM monitoring.hidden_role;
RESET ROLE;

-- 7c. No view row belongs to a hidden role or a nested statement, and a hidden statement can't be reached by id.
--     Expected: hidden_in_top = 0, hidden_or_nested_in_intervals = 0, hidden_statements_with_recent_intervals > 0
--     (Supabase platform activity; this proves the test has something to hide), reachable_through_view = 0.
--     As postgres, but the views apply their own filters regardless of who reads them.
SELECT (SELECT count(*)
        FROM monitoring.top_queries(15) t
        WHERE t.rolname IN (SELECT rolname FROM monitoring.hidden_role))           AS hidden_in_top,
       (SELECT count(*)
        FROM monitoring.statement_intervals_1h v
        JOIN monitoring.statement s ON s.id = v.statement_id
        WHERE NOT s.toplevel
           OR s.rolname IN (SELECT rolname FROM monitoring.hidden_role))           AS hidden_or_nested_in_intervals,
       (SELECT count(DISTINCT i.statement_id)
        FROM monitoring.query_interval i
        JOIN monitoring.statement s ON s.id = i.statement_id
        WHERE i.interval_end >= now() - interval '1 hour'
          AND s.rolname IN (SELECT rolname FROM monitoring.hidden_role))           AS hidden_statements_with_recent_intervals,
       (SELECT count(*)
        FROM monitoring.statement_intervals_1h v
        WHERE v.statement_id IN (SELECT s.id FROM monitoring.statement s
                                 WHERE s.rolname IN (SELECT rolname FROM monitoring.hidden_role))) AS reachable_through_view;

-- 7d. The window condition of top_queries uses the interval_end index, here with a literal 15-minute window.
--     (EXPLAIN of top_queries(15) itself only shows "Function Scan"; 9f checks the function's own generic plan.)
--     Expected: a line "Index Scan using query_interval_interval_end_idx" or "Bitmap Index Scan on
--     query_interval_interval_end_idx" with Index Cond: (interval_end >= (now() - '00:15:00'::interval)).
--     If the table is still small, or most of its rows fall inside the window, a Seq Scan can be the planner's
--     honest choice; 7e then shows the index is at least usable.
EXPLAIN SELECT i.statement_id, sum(i.calls), sum(i.total_exec_time_ms), max(i.interval_end)
FROM monitoring.query_interval i
WHERE i.interval_end   >= now() - interval '15 minutes'
  AND i.interval_start >= now() - interval '15 minutes'
GROUP BY i.statement_id;

-- 7e. Only if 7d showed a Seq Scan: the same plan with sequential scans discouraged (this session only).
SET enable_seqscan = off;
EXPLAIN SELECT i.statement_id, sum(i.calls), sum(i.total_exec_time_ms), max(i.interval_end)
FROM monitoring.query_interval i
WHERE i.interval_end   >= now() - interval '15 minutes'
  AND i.interval_start >= now() - interval '15 minutes'
GROUP BY i.statement_id;
RESET enable_seqscan;

-- 7f. The chart's query (one statement) is served by the primary key, also through the security_barrier view.
--     Expected: "Index Scan using query_interval_pkey" (or a Bitmap Index Scan on it) with statement_id = ...
--     psql's \gset puts a real id into :sid, so the filter is a literal, like the one PostgREST sends.
SELECT min(id) AS sid FROM monitoring.statement \gset
EXPLAIN SELECT * FROM monitoring.statement_intervals_1h WHERE statement_id = :sid;

-- <<< api-views

-- =====================================================================================================
-- >>> top-queries-function
-- monitoring.top_queries(p_minutes) (after 005): definition, grants, results, window validation, index use.
-- Runs AS postgres, through psql (9f uses \gset, 9e relies on psql going on after an error):
--   sed -n '/^-- >>> top-queries-function$/,/^-- <<< top-queries-function$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- =====================================================================================================

-- 9a. The function's definition. Expected: one row, monitoring.top_queries(monitoring.top_queries_window),
--     owner postgres, language sql, security_definer = t, volatility = s (stable), settings = {search_path=""}.
SELECT p.oid::regprocedure              AS function,
       pg_get_userbyid(p.proowner)      AS owner,
       l.lanname                        AS language,
       p.prosecdef                      AS security_definer,
       p.provolatile                    AS volatility,
       p.proconfig                      AS settings
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
JOIN pg_language l ON l.oid = p.prolang
WHERE n.nspname = 'monitoring';

-- 9b. Who may call it. Expected: public_execute = f, anon_execute = t, authenticated_execute = t, and the ACL lists
--     only postgres (owner), anon and authenticated: no "=X/postgres" entry (that would be PUBLIC).
SELECT has_function_privilege('public',        'monitoring.top_queries(monitoring.top_queries_window)', 'EXECUTE') AS public_execute,
       has_function_privilege('anon',          'monitoring.top_queries(monitoring.top_queries_window)', 'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated', 'monitoring.top_queries(monitoring.top_queries_window)', 'EXECUTE') AS authenticated_execute,
       (SELECT proacl FROM pg_proc WHERE oid = 'monitoring.top_queries(monitoring.top_queries_window)'::regprocedure) AS acl;

-- 9c. top_queries(15) returns the same rows as an independent copy of the window query with a literal window
--     (a test oracle only, not used by the app). Floats are rounded: sum() order may differ between plans.
--     Expected: function_rows = reference_rows (> 0 while load ran in the last 15 min), both "only_in_*" = 0.
WITH f AS (
    SELECT statement_id, queryid, rolname, calls, last_seen,
           round(total_exec_time_ms::numeric, 6) AS total, round(mean_exec_time_ms::numeric, 6) AS mean,
           round(share_of_db_time_pct::numeric, 6) AS share
    FROM monitoring.top_queries(15)
),
ref AS (
    SELECT s.id AS statement_id, s.queryid::text AS queryid, s.rolname, w.calls, w.last_seen,
           round(w.total_exec_time_ms::numeric, 6) AS total,
           round((w.total_exec_time_ms / w.calls)::numeric, 6) AS mean,
           round((100 * w.total_exec_time_ms / nullif(sum(w.total_exec_time_ms) OVER (), 0))::numeric, 6) AS share
    FROM (
        SELECT i.statement_id, sum(i.calls)::bigint AS calls, sum(i.total_exec_time_ms) AS total_exec_time_ms,
               max(i.interval_end) AS last_seen
        FROM monitoring.query_interval i
        WHERE i.interval_end   >= now() - interval '15 minutes'
          AND i.interval_start >= now() - interval '15 minutes'
        GROUP BY i.statement_id
    ) w
    JOIN monitoring.statement s ON s.id = w.statement_id
    WHERE s.toplevel
      AND NOT EXISTS (SELECT 1 FROM monitoring.hidden_role h WHERE h.rolname = s.rolname)
)
SELECT (SELECT count(*) FROM f)                                          AS function_rows,
       (SELECT count(*) FROM ref)                                        AS reference_rows,
       (SELECT count(*) FROM (SELECT * FROM f EXCEPT SELECT * FROM ref) x) AS only_in_function,
       (SELECT count(*) FROM (SELECT * FROM ref EXCEPT SELECT * FROM f) x) AS only_in_reference;

-- 9d. Invalid windows are refused before the function runs. Expected: four "OK" notices and no WARNING.
DO $$
DECLARE
    bad integer;
BEGIN
    FOREACH bad IN ARRAY ARRAY[7, 0, -15, 1440] LOOP
        BEGIN
            PERFORM * FROM monitoring.top_queries(bad);
            RAISE WARNING 'UNEXPECTED: top_queries(%) returned instead of failing', bad;
        EXCEPTION WHEN check_violation THEN
            RAISE NOTICE 'OK: top_queries(%) refused (%)', bad, SQLERRM;
        END;
    END LOOP;
    BEGIN
        PERFORM * FROM monitoring.top_queries(NULL);
        RAISE WARNING 'UNEXPECTED: top_queries(NULL) returned instead of failing';
    EXCEPTION WHEN not_null_violation THEN
        RAISE NOTICE 'OK: top_queries(NULL) refused (%)', SQLERRM;
    END;
END
$$;

-- 9e. As anon: the three windows work (row counts usually grow 5 <= 15 <= 60), and an invalid one fails.
--     Expected: one row of three counts, then ONE error: value for domain monitoring.top_queries_window violates
--     check constraint "top_queries_window_allowed".
SET ROLE anon;
SELECT (SELECT count(*) FROM monitoring.top_queries(5))  AS rows_5,
       (SELECT count(*) FROM monitoring.top_queries(15)) AS rows_15,
       (SELECT count(*) FROM monitoring.top_queries(60)) AS rows_60;
SELECT count(*) FROM monitoring.top_queries(7);
RESET ROLE;

-- 9f. Does the function still use the interval_end index?
--     EXPLAIN SELECT * FROM monitoring.top_queries(15) only shows "Function Scan on top_queries": a SECURITY DEFINER
--     function with a SET clause is never inlined, so its inner plan is not visible. On PostgreSQL 17 that inner
--     plan is GENERIC (made once per call without knowing p_minutes). This rebuilds exactly that plan from the
--     function's own stored source (no copy that could drift): p_minutes becomes $1, and the generic plan is forced.
--     Expected: "Index Scan using query_interval_interval_end_idx" or "Bitmap Index Scan on
--     query_interval_interval_end_idx" with Index Cond: (interval_end >= (now() - ('00:01:00'::interval * ...))).
--     If this shows a Seq Scan, the generic plan doesn't use the index; the fix is plpgsql RETURN QUERY, which
--     plans with the real value.
SELECT replace(prosrc, 'p_minutes', '$1') AS top_queries_body
FROM pg_proc
WHERE oid = 'monitoring.top_queries(monitoring.top_queries_window)'::regprocedure \gset
SET plan_cache_mode = force_generic_plan;
PREPARE top_queries_body(monitoring.top_queries_window) AS :top_queries_body;
EXPLAIN EXECUTE top_queries_body(15);
DEALLOCATE top_queries_body;
RESET plan_cache_mode;

-- 9g. Every function in monitoring that PUBLIC, anon or authenticated can execute. Default privileges for
--     functions are deliberately not changed (005 header), so a new function is executable by PUBLIC until it gets
--     its own REVOKE; this list is how a forgotten REVOKE shows up.
--     Expected: EXACTLY ONE row: monitoring.top_queries(monitoring.top_queries_window) | f | t | t.
SELECT p.oid::regprocedure                                      AS function,
       has_function_privilege('public',        p.oid, 'EXECUTE') AS public_execute,
       has_function_privilege('anon',          p.oid, 'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'monitoring'
  AND (has_function_privilege('public',        p.oid, 'EXECUTE')
    OR has_function_privilege('anon',          p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
ORDER BY 1;

-- <<< top-queries-function

-- =====================================================================================================
-- >>> poll-interval
-- The poll interval column, the global-reset index and the dropped view (after 006). Runs AS postgres:
--   sed -n '/^-- >>> poll-interval$/,/^-- <<< poll-interval$/p' db/verify.sql | psql "$DATABASE_URL" -X
-- =====================================================================================================

-- 10a. Schema. Expected: has_column = t, status_has_column = t, has_reset_index = t, has_top_queries_15m = f.
SELECT EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'monitoring' AND table_name = 'poll'
                 AND column_name = 'poll_interval_seconds')                     AS has_column,
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'monitoring' AND table_name = 'collector_status'
                 AND column_name = 'poll_interval_seconds')                     AS status_has_column,
       to_regclass('monitoring.poll_global_reset_idx') IS NOT NULL              AS has_reset_index,
       to_regclass('monitoring.top_queries_15m') IS NOT NULL                    AS has_top_queries_15m;

-- 10b. The collector writes its interval. Expected after the new collector build has polled: the latest polls show
--      POLL_INTERVAL_SECONDS (15 by default); polls written before 006 show NULL.
SELECT polled_at, poll_interval_seconds
FROM monitoring.poll
ORDER BY polled_at DESC
LIMIT 3;

-- 10c. As anon, the status view still works and has the new column. Expected: one row, poll_interval_seconds 15
--      (or NULL until the new collector build has polled).
SET ROLE anon;
SELECT last_poll_at, seconds_since_last_poll, poll_interval_seconds FROM monitoring.collector_status;
RESET ROLE;

-- 10d. last_global_reset_at uses the partial index. Expected: "Index Only Scan" (or "Index Scan") using
--      poll_global_reset_idx; with only a few hundred polls a Seq Scan can still be the planner's honest choice.
EXPLAIN SELECT max(polled_at) FROM monitoring.poll WHERE global_reset;

-- <<< poll-interval
