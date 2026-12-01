package minidbm.collector;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** One poll = one transaction: load state, read pgss, drop hash rows, compute deltas, write, commit. */
public final class Collector {

    private static final Logger log = LoggerFactory.getLogger(Collector.class);

    /** Rows kept for storing, and rows dropped because their text still holds a password hash. */
    public record Filtered(List<StatRow> kept, List<StatRow> dropped) {
    }

    private final DataSource dataSource;
    // Stored with every poll row, so the UI judges "collector down" by the real interval.
    private final int pollIntervalSeconds;
    // Entries already reported as dropped, so each poll doesn't repeat the same WARN forever (then only counted).
    // Only the single poll thread touches it.
    private final Set<StatKey> reportedDrops = new HashSet<>();

    public Collector(DataSource dataSource, int pollIntervalSeconds) {
        this.dataSource = dataSource;
        this.pollIntervalSeconds = pollIntervalSeconds;
    }

    /**
     * The scheduled task. Catches Throwable, not just Exception: anything escaping a scheduled task silently
     * cancels all future runs, and the monitor would go blind without a word.
     */
    public void pollSafely() {
        try {
            pollOnce();
        } catch (Throwable t) {
            // The message never contains row data: the pool sets logServerErrorDetail=false (see Main.createPool).
            log.error("Poll failed, retrying at the next interval: {}: {}", t.getClass().getSimpleName(),
                    t.getMessage());
        }
    }

    void pollOnce() throws SQLException {
        long started = System.nanoTime();
        try (Connection connection = dataSource.getConnection()) {
            connection.setAutoCommit(false);
            try {
                MonitoringRepository.StoredState stored = MonitoringRepository.load(connection);

                Optional<StatementsReader.Snapshot> maybeRead = StatementsReader.read(connection);
                if (maybeRead.isEmpty()) {
                    connection.rollback();
                    log.warn("pg_stat_statements was reset during the read (torn read): poll skipped, nothing written");
                    return;
                }
                StatementsReader.Snapshot read = maybeRead.get();

                Filtered filtered = withoutPasswordHashes(read.rows());
                reportNewDrops(filtered.dropped());

                PollResult result = DeltaCalculator.compute(stored.previous(), read.polledAt(), read.statsReset(),
                        filtered.kept());
                MonitoringRepository.WriteCounts counts =
                        MonitoringRepository.write(connection, read, result, stored.ids(), pollIntervalSeconds);
                connection.commit();

                log.info("Poll {}: rows read {}, redacted {}, dropped {}, intervals written {}, new statements {}, "
                                + "snapshot updates {}, global reset {}, {} ms",
                        result.baseline() ? "baseline" : "normal", read.rows().size(), read.redactedRows(),
                        filtered.dropped().size(), counts.intervals(), counts.newStatements(),
                        counts.snapshotUpdates(), result.globalReset(), (System.nanoTime() - started) / 1_000_000);
            } catch (Exception e) {
                rollbackQuietly(connection, e);
                throw e;
            }
        }
    }

    /**
     * Fail closed per row, not per poll: a row whose text still holds a password hash after redaction is not
     * stored, and the rest of the poll goes on. The database CHECK stays as the backstop for a bug in this check.
     * A dropped entry simply looks "missing" to DeltaCalculator, so it gets no interval rows.
     */
    static Filtered withoutPasswordHashes(List<StatRow> rows) {
        List<StatRow> kept = new ArrayList<>(rows.size());
        List<StatRow> dropped = new ArrayList<>();
        for (StatRow row : rows) {
            if (SecretRedactor.containsPasswordHash(row.query())) {
                dropped.add(row);
            } else {
                kept.add(row);
            }
        }
        return new Filtered(kept, dropped);
    }

    private void reportNewDrops(List<StatRow> dropped) {
        for (StatRow row : dropped) {
            if (reportedDrops.add(row.key())) {
                // Role and queryid only: never the text, which is exactly what we refuse to store.
                log.warn("Dropped a row whose text still holds a password hash after redaction: role={}, queryid={}"
                        + " (not stored; extend SecretRedactor)", row.rolname(), row.key().queryid());
            }
        }
    }

    private static void rollbackQuietly(Connection connection, Exception cause) {
        try {
            connection.rollback();
        } catch (SQLException rollbackFailure) {
            cause.addSuppressed(rollbackFailure); // the original error is the one worth reporting
        }
    }
}
