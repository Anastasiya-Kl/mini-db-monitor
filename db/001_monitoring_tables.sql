-- 001: monitoring tables.
--
-- Run as `postgres` (psql with $DATABASE_URL, or the Supabase SQL editor). The API roles (anon, authenticated)
-- get no access to these tables: 003 revokes what 000's default privileges grant, and they read only through the
-- views in 004 and 006 and the function in 005.
--
-- Re-runnable: CREATE ... IF NOT EXISTS and ON CONFLICT DO NOTHING. Note that IF NOT EXISTS does NOT alter a table
-- that already exists, so a changed definition needs its own migration.
-- One transaction: a failure leaves nothing half-created.

BEGIN;

CREATE SCHEMA IF NOT EXISTS monitoring;  -- normally already created by 000

-- One row per pg_stat_statements entry we have seen. It holds the dimension (text, role) and the persisted
-- snapshot: the last cumulative counters observed. The collector updates the snapshot in the same transaction
-- as the interval rows, so a restart can neither lose nor double-count an interval.
CREATE TABLE IF NOT EXISTS monitoring.statement (
    -- Surrogate key used by query_interval and the UI. The raw queryid is a 64-bit value that JavaScript numbers
    -- cannot represent exactly, and it is not unique on its own anyway.
    id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- pg_stat_statements identity. Since PG14 the same queryid can exist per user, per database and as a
    -- top-level and a nested statement, each with its own counters.
    userid                  oid     NOT NULL,
    dbid                    oid     NOT NULL,
    toplevel                boolean NOT NULL,
    queryid                 bigint  NOT NULL,

    -- Resolved once at first sight, so the views can filter by role name without catalog access.
    rolname                 text    NOT NULL,
    query                   text    NOT NULL,   -- first text seen (normalized, with $1 placeholders)
    first_seen_at           timestamptz NOT NULL,

    -- Snapshot: the counters as of the last poll that saw this entry change.
    last_calls              bigint           NOT NULL,
    last_total_exec_time_ms double precision NOT NULL,
    last_stats_since        timestamptz      NOT NULL,  -- changes when the entry is reset or evicted and re-created
    snapshot_at             timestamptz      NOT NULL,

    CONSTRAINT statement_identity_key UNIQUE (userid, dbid, toplevel, queryid)
);

-- What happened between two polls, for one statement. Only intervals with calls > 0 are stored.
CREATE TABLE IF NOT EXISTS monitoring.query_interval (
    statement_id       bigint      NOT NULL REFERENCES monitoring.statement (id),
    interval_start     timestamptz NOT NULL,   -- previous poll time (DB clock)
    interval_end       timestamptz NOT NULL,   -- this poll time (DB clock)
    calls              bigint           NOT NULL CHECK (calls > 0),
    total_exec_time_ms double precision NOT NULL CHECK (total_exec_time_ms >= 0),
    -- The per-interval mean. Generated, so it can never disagree with total / calls.
    -- (pg_stat_statements.mean_exec_time is the mean since reset and would hide a fresh regression.)
    mean_exec_time_ms  double precision GENERATED ALWAYS AS (total_exec_time_ms / calls) STORED,

    -- Serves "time series for one statement" and rejects a duplicate write of the same interval.
    -- It also covers the foreign key, so no separate index on statement_id is needed.
    PRIMARY KEY (statement_id, interval_end),
    CHECK (interval_end > interval_start)
);

-- Serves "last N minutes across all statements" (the top-queries view).
CREATE INDEX IF NOT EXISTS query_interval_interval_end_idx
    ON monitoring.query_interval (interval_end);

-- One row per successful poll. The latest row is the collector's global state (previous poll time and
-- stats_reset). An empty table means the next poll is the first one ever (baseline). The UI also uses it to
-- show how fresh the data is.
CREATE TABLE IF NOT EXISTS monitoring.poll (
    polled_at         timestamptz PRIMARY KEY,  -- clock_timestamp() at the read; the PK index also serves "latest poll"
    stats_reset       timestamptz NOT NULL,     -- from extensions.pg_stat_statements_info
    dealloc           bigint      NOT NULL,     -- entries evicted since the reset; a rise means we may undercount
    is_baseline       boolean     NOT NULL,     -- true for the first poll ever: no intervals written
    global_reset      boolean     NOT NULL,     -- stats_reset changed since the previous poll
    intervals_written integer     NOT NULL
);

-- Roles the UI views hide. They are still collected (hiding is a presentation decision), and unhiding one is a
-- single DELETE. A deny-list, not an allow-list: a new application role shows up by default.
CREATE TABLE IF NOT EXISTS monitoring.hidden_role (
    rolname text PRIMARY KEY,
    reason  text NOT NULL
);

INSERT INTO monitoring.hidden_role (rolname, reason) VALUES
    ('anon',                       'PostgREST reads with the publishable key, including this UI''s own reads'),
    ('authenticated',              'PostgREST reads by signed-in users (Supabase API)'),
    ('authenticator',              'PostgREST login role (Supabase API)'),
    ('service_role',               'Supabase service key (platform)'),
    ('supabase_admin',             'Supabase platform administration'),
    ('supabase_auth_admin',        'Supabase Auth service'),
    ('supabase_storage_admin',     'Supabase Storage service'),
    ('supabase_realtime_admin',    'Supabase Realtime service'),
    ('supabase_replication_admin', 'Supabase replication'),
    ('pgbouncer',                  'Connection pooler auth queries'),
    ('dashboard_user',             'Supabase dashboard'),
    ('monitor_collector',          'This collector; already excluded at collection time')
ON CONFLICT (rolname) DO NOTHING;

COMMIT;
