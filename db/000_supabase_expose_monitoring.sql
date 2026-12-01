-- Supabase only: let the React UI read the `monitoring` schema (read-only) with the public key.
--
-- 1. Run this in the Supabase SQL editor, connected as the same role your collector uses (postgres).
-- 2. In the dashboard, open the Data API settings and add `monitoring` to "Exposed schemas".
-- 3. In React: createClient(url, anonKey, { db: { schema: 'monitoring' } })
--
-- Read-only access for the public key is acceptable here because the data is demo metrics only.

CREATE SCHEMA IF NOT EXISTS monitoring;

GRANT USAGE ON SCHEMA monitoring TO anon, authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA monitoring TO anon, authenticated;

-- Tables and views the collector creates later are readable too.
-- (Applies to objects created by the role that runs this script.)
ALTER DEFAULT PRIVILEGES IN SCHEMA monitoring GRANT SELECT ON TABLES TO anon, authenticated;
