-- 004: the chart's views. With collector_status (006) and top_queries (005), the ONLY Data API surface of the
-- monitoring schema.
--
-- Access model (see 003): anon/authenticated have no rights on the base tables, and default privileges give them
-- nothing. These views are owned by postgres and are NOT security_invoker, so they read the base tables with the
-- owner's rights; each view is a reviewed projection of what the publishable key may see, and is granted
-- explicitly below. Supabase's advisor flags this as a "security definer view"; that is intended: with
-- security_invoker the views would need SELECT on the base tables, which would expose them to the API.
--
-- security_barrier: a filter sent by the client (PostgREST ?col=...) can't be evaluated below the view's own
-- filters, so a non-leakproof client expression can't observe rows of hidden roles. Leakproof comparisons such as
-- statement_id = 42 are still pushed down, so indexes keep working.
--
-- Every view hides roles listed in monitoring.hidden_role and non-toplevel statements, including the per-statement
-- intervals view: a hidden role's statement must not be reachable by guessing its id.
-- The top queries are not a view: they are the function monitoring.top_queries(p_minutes) in 005.
--
-- Run as postgres. Re-runnable: DROP + CREATE, then the GRANTs again (a dropped view loses its grants).

BEGIN;

DROP VIEW IF EXISTS monitoring.statement_intervals_1h;
DROP VIEW IF EXISTS monitoring.poll_times_1h;

-- Intervals of the last hour, for the chart of one statement (the UI filters statement_id=eq.<id>; that filter is
-- leakproof, so it is pushed down to the (statement_id, interval_end) primary key). Intervals that END in the last
-- hour; the chart's time axis clips the part before it. duration_seconds is for the tooltip.
CREATE VIEW monitoring.statement_intervals_1h WITH (security_barrier = true, security_invoker = false) AS
SELECT i.statement_id,
       i.interval_start,
       i.interval_end,
       extract(epoch FROM i.interval_end - i.interval_start)::double precision AS duration_seconds,
       i.calls,
       i.total_exec_time_ms,
       i.mean_exec_time_ms
FROM monitoring.query_interval i
JOIN monitoring.statement s ON s.id = i.statement_id
WHERE i.interval_end >= now() - interval '1 hour'
  AND s.toplevel
  AND NOT EXISTS (SELECT 1 FROM monitoring.hidden_role h WHERE h.rolname = s.rolname);

-- Poll times of the last hour. A poll with no interval row for a statement means "0 calls" for that statement
-- (zero-call intervals are not stored), so the chart fills those gaps from here.
CREATE VIEW monitoring.poll_times_1h WITH (security_barrier = true, security_invoker = false) AS
SELECT polled_at, is_baseline, global_reset
FROM monitoring.poll
WHERE polled_at >= now() - interval '1 hour';

-- Explicit grants: 003 revoked the default ones, so nothing else in this schema is readable by these roles.
GRANT SELECT ON monitoring.statement_intervals_1h,
                monitoring.poll_times_1h
    TO anon, authenticated;

-- Tell PostgREST to reload its schema cache. NOTIFY is delivered at COMMIT, so it reloads after the views exist.
NOTIFY pgrst, 'reload schema';

COMMIT;
