-- 006: the collector's poll interval; the collector_status view (its only definition); an index for the last global
-- reset; no top_queries_15m.
--
-- Run as postgres, after 005 and BEFORE starting a collector build that writes poll_interval_seconds. Re-runnable.

BEGIN;

-- 1. The interval each poll ran with (POLL_INTERVAL_SECONDS). NULL for polls written before this column existed.
--    monitor_collector's table-level INSERT and SELECT on poll (002) cover new columns, so no grant changes.
ALTER TABLE monitoring.poll
    ADD COLUMN IF NOT EXISTS poll_interval_seconds integer CHECK (poll_interval_seconds > 0);

-- 2. Collector health, always exactly ONE row (all NULL before the first poll), so the UI can tell "collector never
--    ran / down" from "no queries in the window". Security-definer and security_barrier like the views in 004.
--    CREATE OR REPLACE may only append columns, so new columns go last.
CREATE OR REPLACE VIEW monitoring.collector_status WITH (security_barrier = true, security_invoker = false) AS
SELECT p.polled_at                                                      AS last_poll_at,
       extract(epoch FROM now() - p.polled_at)::double precision        AS seconds_since_last_poll,
       p.is_baseline                                                    AS last_poll_was_baseline,
       p.intervals_written                                              AS last_poll_intervals,
       p.stats_reset,
       -- served by poll_global_reset_idx (section 3)
       (SELECT max(polled_at) FROM monitoring.poll WHERE global_reset)  AS last_global_reset_at,
       p.poll_interval_seconds
FROM (SELECT 1) AS one_row
LEFT JOIN LATERAL (
    SELECT * FROM monitoring.poll ORDER BY polled_at DESC LIMIT 1       -- the poll primary key serves this
) p ON true;

-- Explicit grant: 003 revoked the default ones.
GRANT SELECT ON monitoring.collector_status TO anon, authenticated;

-- 3. last_global_reset_at is read on every status request; without this it scans every poll ever written.
CREATE INDEX IF NOT EXISTS poll_global_reset_idx ON monitoring.poll (polled_at) WHERE global_reset;

-- 4. The UI reads top queries only through monitoring.top_queries(p_minutes) (005).
DROP VIEW IF EXISTS monitoring.top_queries_15m;

-- Reload the API schema cache at COMMIT (new column, dropped view).
NOTIFY pgrst, 'reload schema';

COMMIT;
