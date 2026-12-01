-- 003: protect secrets that pg_stat_statements may contain.
--
-- Utility statements keep their literals in pg_stat_statements, so it holds texts such as
-- ALTER USER "monitor_collector" PASSWORD '<a SCRAM verifier>' (Supabase runs \password as supabase_admin).
-- The collector redacts query texts in Java before anything is written (SecretRedactor). This migration adds the
-- two database-side layers:
--   1. A CHECK tripwire: a statement row that still contains a password verifier is rejected, so a redaction bug
--      fails the poll loudly instead of storing the secret.
--   2. Fail-closed API access: anon/authenticated (the publishable key) cannot read the base tables, and
--      tables or views created later are not readable by default. 004 and 006 grant SELECT on each view explicitly.
--
-- Run as postgres, BEFORE the collector writes its first row. Re-runnable. db/000 stays an unchanged copy of the
-- assignment script; section 2 undoes its grants.
--
-- IMPORTANT: this file's own text ends up in pg_stat_statements (track_utility = on). No SQL sent to the database,
-- comments included, may contain a verifier-shaped string, or the CHECK would reject the collector's copy of it.

BEGIN;

-- 1. Tripwire. The two formats PostgreSQL stores passwords in: a SCRAM verifier starts with the mechanism name
--    followed by a dollar sign, and a legacy md5 hash is 'md5' followed by 32 hex digits.
--    The SCRAM pattern is split into two literals ON PURPOSE: written as one literal, this statement's own text in
--    pg_stat_statements would contain it and be rejected. SecretRedactor.containsPasswordHash mirrors this CHECK.
ALTER TABLE monitoring.statement DROP CONSTRAINT IF EXISTS statement_query_no_password_hash;
ALTER TABLE monitoring.statement ADD CONSTRAINT statement_query_no_password_hash
    CHECK (strpos(query, 'SCRAM-SHA-' || '256$') = 0
           AND query !~ 'md5[0-9a-f]{32}');

-- 2a. Base tables: nothing for the publishable key. REVOKE ALL rather than only SELECT, so no stray grant survives.
--     The tables are named one by one, not "ALL TABLES IN SCHEMA": re-running this after 004 would otherwise also
--     revoke the view grants.
REVOKE ALL ON monitoring.statement, monitoring.query_interval, monitoring.poll, monitoring.hidden_role
    FROM anon, authenticated;

-- 2b. Tables and views that postgres creates in this schema later get no automatic grant any more (this undoes
--     000's ALTER DEFAULT PRIVILEGES). A forgotten GRANT now hides data instead of exposing it.
--     USAGE on the schema stays: anon needs it to read the views.
ALTER DEFAULT PRIVILEGES IN SCHEMA monitoring REVOKE ALL ON TABLES FROM anon, authenticated;

COMMIT;
