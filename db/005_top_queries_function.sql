-- 005: monitoring.top_queries(p_minutes): the top-queries window as a parameter (5, 15 or 60 minutes).
--
-- One source of truth: the top-queries window logic lives only in this function; the UI calls it for 5, 15 and 60.
--
-- Access, fail-closed like the views: SECURITY DEFINER (anon has no rights on the base tables, the function reads
-- them with its owner's rights), owned by postgres, SET search_path = '' with every monitoring object
-- schema-qualified (built-ins such as now() and sum() resolve in pg_catalog, which is always searched first).
-- EXECUTE is revoked from PUBLIC and granted to anon and authenticated only.
--
-- Default privileges for functions are not changed: a per-schema REVOKE of PUBLIC's EXECUTE is a no-op, and the
-- role-wide form would affect every function postgres creates in any schema. So each function in monitoring gets
-- its own REVOKE ... FROM PUBLIC (section 3); verify.sql 9g lists the functions the API roles can execute.
--
-- Run as postgres, after 004. Re-runnable.
-- Changing the allowed windows: edit the list in section 1, re-run this file, and edit WINDOWS in ui/src/timeWindow.ts.

BEGIN;

-- 1. The allowed windows, as a type. A wrong value fails while being converted to the parameter type, before the
--    function runs: an unbounded window through the public API would let anyone scan the whole table.
--    (LANGUAGE sql has no RAISE; a domain keeps the function declarative and needs no dynamic SQL.)
--    Created once; the CHECK is then dropped and re-added, so a re-run always applies the list below.
DO $$
BEGIN
    IF to_regtype('monitoring.top_queries_window') IS NULL THEN
        CREATE DOMAIN monitoring.top_queries_window AS integer NOT NULL;
    END IF;
END
$$;
ALTER DOMAIN monitoring.top_queries_window DROP CONSTRAINT IF EXISTS top_queries_window_must_be_5_15_or_60; -- old name
ALTER DOMAIN monitoring.top_queries_window DROP CONSTRAINT IF EXISTS top_queries_window_allowed;
ALTER DOMAIN monitoring.top_queries_window
    ADD CONSTRAINT top_queries_window_allowed CHECK (VALUE IN (5, 15, 60));

-- 2. The function: one row per statement, sorted and limited by the caller (PostgREST).
--    - hidden roles and nested statements are excluded, like in the views (004);
--    - only intervals FULLY inside the window (interval_start >= now() - window), so a long interval after a
--      collector outage is never squeezed into it;
--    - interval_end >= now() - window is implied by that, but it is the condition the interval_end index matches;
--    - mean = sum(total) / sum(calls) (weighted), share = % of the visible DB time in the window.
CREATE OR REPLACE FUNCTION monitoring.top_queries(p_minutes monitoring.top_queries_window)
RETURNS TABLE (
    statement_id         bigint,
    queryid              text,
    rolname              text,
    query                text,
    calls                bigint,
    total_exec_time_ms   double precision,
    mean_exec_time_ms    double precision,
    share_of_db_time_pct double precision,
    last_seen            timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT s.id,
           s.queryid::text,
           s.rolname,
           s.query,
           w.calls,
           w.total_exec_time_ms,
           w.total_exec_time_ms / w.calls,
           100 * w.total_exec_time_ms / nullif(sum(w.total_exec_time_ms) OVER (), 0),
           w.last_seen
    FROM (
        SELECT i.statement_id,
               sum(i.calls)::bigint      AS calls,
               sum(i.total_exec_time_ms) AS total_exec_time_ms,
               max(i.interval_end)       AS last_seen
        FROM monitoring.query_interval AS i
        WHERE i.interval_end   >= now() - interval '1 minute' * p_minutes  -- index condition
          AND i.interval_start >= now() - interval '1 minute' * p_minutes  -- fully inside the window
        GROUP BY i.statement_id
    ) AS w
    JOIN monitoring.statement AS s ON s.id = w.statement_id
    WHERE s.toplevel
      AND NOT EXISTS (SELECT 1 FROM monitoring.hidden_role AS h WHERE h.rolname = s.rolname)
$$;

-- 3. Explicit grants. The REVOKE is essential: a new function is executable by PUBLIC by default (see the header).
REVOKE ALL ON FUNCTION monitoring.top_queries(monitoring.top_queries_window) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring.top_queries(monitoring.top_queries_window) TO anon, authenticated;

-- Reload the API schema cache at COMMIT, so /rpc/top_queries appears.
NOTIFY pgrst, 'reload schema';

COMMIT;
