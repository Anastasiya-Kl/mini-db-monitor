package minidbm.collector;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;

/**
 * Reads pg_stat_statements once. Every query text is redacted here, before it leaves this class, so nothing
 * downstream (repository, logs) can ever see an unredacted text. Never logs query text.
 *
 * <p>Uses the caller's connection, so the read can be part of the poll transaction.
 */
public final class StatementsReader {

    /** One consistent read. polledAt and statsReset come from the DB, never the JVM clock. */
    public record Snapshot(Instant polledAt, Instant statsReset, long dealloc, List<StatRow> rows,
                           int redactedRows) {

        public Snapshot {
            rows = List.copyOf(rows);
        }
    }

    // clock_timestamp(), not now(): now() is frozen at transaction start, which can be well before this read.
    // Read in the same statement as stats_reset, right before pg_stat_statements, so polledAt is the read time.
    private static final String INFO_SQL =
            "SELECT clock_timestamp() AS polled_at, stats_reset, dealloc FROM extensions.pg_stat_statements_info";

    private static final String STATS_RESET_SQL = "SELECT stats_reset FROM extensions.pg_stat_statements_info";

    private static final String STATEMENTS_SQL = """
            SELECT s.userid, s.dbid, s.toplevel, s.queryid,
                   coalesce(r.rolname, s.userid::text)           AS rolname,  -- role dropped since: keep its oid
                   coalesce(s.query, '<query text unavailable>') AS query,    -- NULL if the text file is unreadable
                   s.calls, s.total_exec_time, s.stats_since
            FROM extensions.pg_stat_statements s
            LEFT JOIN pg_roles r ON r.oid = s.userid
            WHERE s.userid <> (SELECT oid FROM pg_roles WHERE rolname = current_user)  -- not the collector itself
              AND s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())  -- the shop database only
              AND s.queryid IS NOT NULL
            """;

    private StatementsReader() {
    }

    /**
     * Returns the snapshot, or empty if pg_stat_statements was reset while we were reading it (torn read).
     * In that case the caller skips the poll; the next poll sees the new stats_reset and handles it as a reset.
     */
    public static Optional<Snapshot> read(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            Instant polledAt;
            Instant statsResetBefore;
            long dealloc;
            try (ResultSet rs = statement.executeQuery(INFO_SQL)) {
                if (!rs.next()) {
                    throw new SQLException("pg_stat_statements_info returned no row");
                }
                polledAt = Jdbc.instant(rs, "polled_at");
                statsResetBefore = Jdbc.instant(rs, "stats_reset");
                dealloc = rs.getLong("dealloc");
            }

            List<StatRow> rows = new ArrayList<>();
            int redactedRows = 0;
            try (ResultSet rs = statement.executeQuery(STATEMENTS_SQL)) {
                while (rs.next()) {
                    String original = rs.getString("query");
                    String redacted = SecretRedactor.redact(original);
                    if (!redacted.equals(original)) {
                        redactedRows++;
                    }
                    StatKey key = new StatKey(rs.getLong("userid"), rs.getLong("dbid"), rs.getBoolean("toplevel"),
                            rs.getLong("queryid"));
                    Counters counters = new Counters(rs.getLong("calls"), rs.getDouble("total_exec_time"),
                            Jdbc.instant(rs, "stats_since"));
                    rows.add(new StatRow(key, rs.getString("rolname"), redacted, counters));
                }
            }

            // Torn-read guard: a reset between the two info reads means some rows are from before the reset and
            // some from after it. Such a mix could double count, so the whole read is discarded.
            Instant statsResetAfter;
            try (ResultSet rs = statement.executeQuery(STATS_RESET_SQL)) {
                rs.next();
                statsResetAfter = Jdbc.instant(rs, "stats_reset");
            }
            if (!Objects.equals(statsResetBefore, statsResetAfter)) {
                return Optional.empty();
            }
            return Optional.of(new Snapshot(polledAt, statsResetBefore, dealloc, rows, redactedRows));
        }
    }
}
