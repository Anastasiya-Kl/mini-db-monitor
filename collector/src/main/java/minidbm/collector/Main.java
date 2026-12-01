package minidbm.collector;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Entry point.
 * <ul>
 *   <li>no arguments: run the collector: poll every POLL_INTERVAL_SECONDS until stopped (Ctrl+C / SIGTERM);</li>
 *   <li>{@code --read-once}: read pg_stat_statements once through StatementsReader and log counts only.</li>
 * </ul>
 * Exit codes: 0 ok, 1 runtime failure, 2 bad configuration or arguments, or an unsupported pg_stat_statements.
 */
public final class Main {

    private static final Logger log = LoggerFactory.getLogger(Main.class);
    private static final long SHUTDOWN_WAIT_SECONDS = 10;

    /** The database can't feed the collector (see PgssSupport): a setup problem, so exit code 2 like bad config. */
    private static final class UnsupportedDatabaseException extends Exception {
        UnsupportedDatabaseException(String message) {
            super(message);
        }
    }

    private Main() {
    }

    public static void main(String[] args) {
        boolean readOnce = args.length == 1 && args[0].equals("--read-once");
        if (args.length > 0 && !readOnce) {
            log.error("Unknown arguments. Usage: java -jar collector.jar [--read-once]");
            System.exit(2);
            return;
        }

        Config config;
        try {
            config = Config.fromEnvironment(System.getenv());
        } catch (IllegalArgumentException e) {
            log.error("{}", e.getMessage());
            System.exit(2);
            return;
        }
        log.info("Starting with {}", config);

        if (readOnce) {
            int exitCode;
            try (HikariDataSource pool = createPool(config)) {
                logPool(pool);
                requireSupportedPgss(pool);
                exitCode = readOnce(pool);
            } catch (UnsupportedDatabaseException e) {
                log.error("{}", e.getMessage());
                exitCode = 2;
            } catch (Exception e) {
                // The message names the user and host but never the password (and, see createPool, never row data).
                log.error("--read-once failed: {}", e.getMessage());
                exitCode = 1;
            }
            System.exit(exitCode);
            return;
        }

        try {
            startCollector(config);
        } catch (UnsupportedDatabaseException e) {
            log.error("{}", e.getMessage());
            System.exit(2);
        } catch (Exception e) {
            log.error("Startup failed: {}", e.getMessage());
            System.exit(1);
        }
        // main returns here; the scheduler's (non-daemon) thread keeps the JVM running until shutdown.
    }

    private static void startCollector(Config config) throws SQLException, UnsupportedDatabaseException {
        // Creating the pool opens connections right away, so bad credentials or an unreachable host fail here,
        // at startup, instead of on every poll.
        HikariDataSource pool = createPool(config);
        try {
            logPool(pool);
            checkConnectivity(pool);
            requireSupportedPgss(pool);
        } catch (SQLException | UnsupportedDatabaseException | RuntimeException e) {
            pool.close();
            throw e;
        }

        Collector collector = new Collector(pool, config.pollIntervalSeconds());
        ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
        Runtime.getRuntime().addShutdownHook(new Thread(() -> shutdown(scheduler, pool), "shutdown"));
        // Fixed DELAY, not fixed rate: the next poll starts N s after the previous one ENDS, so polls never overlap.
        // A slow poll only delays the next one; the intervals stay exact because their bounds are DB timestamps.
        scheduler.scheduleWithFixedDelay(collector::pollSafely, 0, config.pollIntervalSeconds(), TimeUnit.SECONDS);
        log.info("Collector started: polling every {} s (Ctrl+C to stop)", config.pollIntervalSeconds());
    }

    /** Runs on Ctrl+C / SIGTERM: no new polls, let a running poll finish (up to 10 s), then close the pool. */
    private static void shutdown(ScheduledExecutorService scheduler, HikariDataSource pool) {
        log.info("Shutting down: waiting up to {} s for a running poll", SHUTDOWN_WAIT_SECONDS);
        scheduler.shutdown(); // cancels the periodic task; a poll that is already running continues
        try {
            if (!scheduler.awaitTermination(SHUTDOWN_WAIT_SECONDS, TimeUnit.SECONDS)) {
                log.warn("Poll still running after {} s; stopping it. Its transaction is rolled back, nothing "
                        + "half-written", SHUTDOWN_WAIT_SECONDS);
                scheduler.shutdownNow();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        pool.close(); // closing the connection of an unfinished poll makes the server roll its transaction back
        log.info("Stopped");
    }

    private static void logPool(HikariDataSource pool) {
        log.info("Pool '{}': maximumPoolSize={}, minimumIdle={}, connectionTimeout={} ms",
                pool.getPoolName(), pool.getMaximumPoolSize(), pool.getMinimumIdle(), pool.getConnectionTimeout());
    }

    static HikariDataSource createPool(Config config) {
        HikariConfig hikari = new HikariConfig();
        hikari.setPoolName("monitor-collector");
        hikari.setJdbcUrl(config.jdbcUrl());
        hikari.setUsername(config.user());
        hikari.setPassword(config.password());
        // Polls never overlap, so one connection does the work; the second lets a broken one be replaced
        // without waiting. Small on purpose: the free-tier pooler has a low connection limit.
        hikari.setMaximumPoolSize(2);
        // Fail fast when the DB is unreachable (Hikari's default is 30 s); the next poll simply retries.
        hikari.setConnectionTimeout(5_000);
        // Shows up as application_name in pg_stat_activity, so the collector's sessions are easy to spot.
        hikari.addDataSourceProperty("ApplicationName", "mini-dbm-collector");
        // Keep the server's DETAIL out of exception messages. When the CHECK in db/003 rejects a row, DETAIL is
        // "Failing row contains (...)": the full row, including the very secret the CHECK just blocked.
        hikari.addDataSourceProperty("logServerErrorDetail", "false");
        // Seconds; above the role's 30 s statement_timeout, which is server-side and can't end a half-open connection
        // that would otherwise block the single poll thread forever.
        hikari.addDataSourceProperty("socketTimeout", "60");
        return new HikariDataSource(hikari);
    }

    private static void checkConnectivity(HikariDataSource pool) throws SQLException {
        try (Connection connection = pool.getConnection();
             Statement statement = connection.createStatement();
             ResultSet rs = statement.executeQuery(
                     "SELECT current_user, current_setting('server_version') AS server_version")) {
            rs.next();
            log.info("Connected as current_user={} to PostgreSQL {}", rs.getString(1), rs.getString(2));
        }
    }

    /** Fails with one clear message when pg_stat_statements is missing, too old or not in schema extensions. */
    private static void requireSupportedPgss(HikariDataSource pool)
            throws SQLException, UnsupportedDatabaseException {
        try (Connection connection = pool.getConnection()) {
            Optional<String> problem = PgssSupport.check(connection);
            if (problem.isPresent()) {
                throw new UnsupportedDatabaseException(problem.get());
            }
        }
    }

    /** Reads pg_stat_statements once and logs counts only. Never logs query text and never writes. */
    private static int readOnce(HikariDataSource pool) throws SQLException {
        try (Connection connection = pool.getConnection()) {
            // "No writes" is enforced by the database: a READ ONLY transaction, rolled back at the end.
            connection.setAutoCommit(false);
            connection.setReadOnly(true);
            try {
                Optional<StatementsReader.Snapshot> read = StatementsReader.read(connection);
                if (read.isEmpty()) {
                    log.warn("pg_stat_statements was reset during the read (torn read); nothing to report, run again");
                    return 1;
                }
                return report(read.get());
            } finally {
                connection.rollback();
            }
        }
    }

    private static int report(StatementsReader.Snapshot snapshot) {
        log.info("Read {} rows (polledAt={}, stats_reset={}, dealloc={})", snapshot.rows().size(),
                snapshot.polledAt(), snapshot.statsReset(), snapshot.dealloc());

        Map<String, Long> rowsPerRole = snapshot.rows().stream()
                .collect(Collectors.groupingBy(StatRow::rolname, TreeMap::new, Collectors.counting()));
        rowsPerRole.forEach((role, count) -> log.info("  role {}: {} rows", role, count));

        log.info("Rows redacted: {}", snapshot.redactedRows());

        long passwordHashes = snapshot.rows().stream()
                .filter(r -> SecretRedactor.containsPasswordHash(r.query())).count();
        log.info("Rows the database CHECK would reject (SCRAM or md5 verifier): {} (must be 0)", passwordHashes);

        if (passwordHashes > 0) {
            log.error("Redaction is incomplete: the collector would drop these rows (fail closed per row). "
                    + "Query text is not logged; extend SecretRedactor.");
            return 1;
        }
        return 0;
    }
}
