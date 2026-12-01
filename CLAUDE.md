# Mini Database Monitor: notes for AI coding tools

A Java collector polls `pg_stat_statements` (Supabase, PostgreSQL 17, pgss 1.11) and stores per-interval deltas in
the `monitoring` schema; a React page reads that schema through supabase-js. See README.md for the full picture.

## Stack
- `collector/`: Java 21, Maven Wrapper, plain JDBC + HikariCP 7, pgjdbc 42.7, slf4j-simple, JUnit 5. No framework.
- `ui/`: React 19 + TypeScript 7 + Vite 8 + supabase-js 2 + Recharts 3. Node >= 22.18. No backend API.
- `db/`: numbered migrations `000`–`006`, plus `verify.sql` (manual checks in named blocks).

## Commands
- Collector build and tests: `cd collector && ./mvnw -q test` / `./mvnw -q package`
- Run the collector from the repo root, env loaded with `set -a; source .env; set +a`:
  `java -jar collector/target/collector.jar` (`--read-once`: read pg_stat_statements once, log counts only).
  Not `mvnw exec:java`: Maven's `-q` hides the app's logs.
- UI: `cd ui && npm install`, `npm run typecheck`, `npm test` (node --test), `npm run build`, `npm run dev`
- Migrations, in order, as postgres: `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/00N_....sql`
- One verify block: `sed -n '/^-- >>> NAME$/,/^-- <<< NAME$/p' db/verify.sql | psql "$DATABASE_URL" -X`

## Invariants
- Every timestamp comes from the DB clock (`clock_timestamp()` for the poll time, `stats_since`, `stats_reset`);
  the UI computes ages from DB-provided seconds plus `performance.now()`, never the browser's wall clock.
- One transaction per poll: load state, read pgss (torn-read guard), compute deltas, write, commit; roll back on any
  error. The delta rules live in the pure `DeltaCalculator` and are unit-tested.
- Statement identity is `(userid, dbid, toplevel, queryid)`; the collector excludes its own role by `userid`.
- Fail-closed API access: anon/authenticated can read nothing in `monitoring` except the views (004, 006) and the
  function `top_queries` (005), each granted explicitly. Every new function needs its own `REVOKE ... FROM PUBLIC`.
- Secrets: `SecretRedactor` redacts query texts before anything is written; rows that still hold a password hash are
  dropped; a CHECK on `monitoring.statement.query` is the backstop. No SQL sent to the database may contain a
  verifier-shaped string (`grep -nE 'SCRAM-SHA-256|md5[0-9a-f]{32}' db/*.sql` must be empty). Never log query text.
- The top-queries window is the domain `monitoring.top_queries_window` (5, 15 or 60); the UI calls one RPC.
- The collector's grants are minimal (002): no DELETE, INSERT only on `query_interval` (so no RETURNING/ON CONFLICT
  there), column-level UPDATE on the snapshot columns of `statement`.

## Working rules
- Never read `.env`; never hardcode credentials (everything comes from environment variables; keep `.env.example`
  in sync).
- Never run git commands that change history (commit, push, rebase, reset); the repository owner manages git.
- The repository owner runs psql, the migrations and the collector against the database; tools may build and test
  only.
- Comments say what the code does and why, in present tense, in one or two lines.
