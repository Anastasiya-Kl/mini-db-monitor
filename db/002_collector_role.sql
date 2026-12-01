-- 002: the collector's login role and its minimal privileges.
--
-- Run as `postgres` (psql with $DATABASE_URL, or the Supabase SQL editor). Re-runnable.
--
-- The password is NOT set here, so it never lands in git. Until it is set, the role cannot log in. Set it once with:
--     psql "$DATABASE_URL" -c '\password monitor_collector'
-- psql prompts for it and sends only a SCRAM hash, so the plaintext never reaches server logs,
-- pg_stat_statements or shell history. A psql -v variable is not used, because :'var' is not interpolated inside
-- the DO block below and would leak the value into shell history.

BEGIN;

-- CREATE ROLE has no IF NOT EXISTS, so check pg_roles first.
-- CREATE ROLE defaults to NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; db/verify.sql checks them.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'monitor_collector') THEN
        CREATE ROLE monitor_collector LOGIN;
    END IF;
END
$$;

-- Ensures the two attributes we rely on even if the role already existed. INHERIT is required: the pg_monitor
-- privileges below only apply through inheritance.
-- Deliberately no NOSUPERUSER/NOREPLICATION/NOBYPASSRLS here: since PG16, naming those attributes in ALTER ROLE
-- (even the NO forms) requires the current role to have them, and postgres is not a superuser on Supabase.
ALTER ROLE monitor_collector WITH LOGIN INHERIT;

-- pg_monitor includes pg_read_all_stats, which shows the query text of OTHER roles' statements. Without it,
-- those rows read '<insufficient privilege>'. postgres holds pg_monitor WITH ADMIN OPTION, so it may grant it.
GRANT pg_monitor TO monitor_collector;

-- Bounds a stuck poll. Applied at login, so it also holds through the Session pooler.
ALTER ROLE monitor_collector SET statement_timeout = '30s';

-- ---------------------------------------------------------------------------------------------------------------
-- pg_stat_statements lives in schema `extensions`.
-- These grants are probably redundant: the extension grants SELECT on both views to PUBLIC, and Supabase may already
-- grant USAGE on the schema. They are explicit so the dependency is documented. If postgres lacks the grant option,
-- GRANT only emits a WARNING ("no privileges were granted"); db/verify.sql (block collector-role) shows the result.
-- ---------------------------------------------------------------------------------------------------------------
GRANT USAGE  ON SCHEMA extensions                  TO monitor_collector;
GRANT SELECT ON extensions.pg_stat_statements      TO monitor_collector;
GRANT SELECT ON extensions.pg_stat_statements_info TO monitor_collector;

-- ---------------------------------------------------------------------------------------------------------------
-- monitoring: only what one poll needs. No DELETE anywhere (retention is out of scope) and nothing on hidden_role
-- (only the UI views use it).
-- ---------------------------------------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA monitoring TO monitor_collector;

-- statement: SELECT loads the snapshot and ids; INSERT adds newly seen statements.
-- UPDATE is column-level: the collector may move the snapshot forward but cannot rewrite a statement's
-- identity, role or text.
GRANT SELECT, INSERT ON monitoring.statement TO monitor_collector;
GRANT UPDATE (last_calls, last_total_exec_time_ms, last_stats_since, snapshot_at)
    ON monitoring.statement TO monitor_collector;

-- No sequence grant is needed for statement.id. It is an IDENTITY column, and PostgreSQL does not check sequence
-- privileges for identity columns (it does for serial/nextval defaults). INSERT on the table is enough.
-- db/verify.sql (block collector-role, 2j) proves this with a rolled-back insert.

-- query_interval: INSERT only. The collector never reads intervals back. The foreign key check on statement(id)
-- runs with the privileges of the referenced table's owner, so it needs nothing extra.
-- Without SELECT, the collector's INSERTs here must not use RETURNING or ON CONFLICT.
GRANT INSERT ON monitoring.query_interval TO monitor_collector;

-- poll: SELECT reads the latest poll (previous poll time and stats_reset); INSERT records each poll.
GRANT SELECT, INSERT ON monitoring.poll TO monitor_collector;

COMMIT;
