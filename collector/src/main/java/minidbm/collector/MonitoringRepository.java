package minidbm.collector;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Reads and writes the monitoring schema. Uses the caller's connection, so everything is part of the poll
 * transaction. Stays within db/002's grants: no RETURNING or ON CONFLICT on query_interval, no DELETE anywhere,
 * and UPDATE only on statement's snapshot columns.
 */
public final class MonitoringRepository {

    /** What is stored: the previous state (null before the first poll ever) and each statement's surrogate id. */
    public record StoredState(PreviousState previous, Map<StatKey, Long> ids) {
    }

    /**
     * How a poll's snapshot changes map onto monitoring.statement. Same merge as DeltaCalculatorTest.stateAfter:
     * a stored row gets only its snapshot updated (by id); a new row is inserted once; anything else is untouched.
     */
    public record SnapshotWrites(List<StatRow> inserts, Map<Long, Counters> updates) {

        public static SnapshotWrites of(List<StatRow> snapshotChanges, Map<StatKey, Long> storedIds) {
            List<StatRow> inserts = new ArrayList<>();
            Map<Long, Counters> updates = new LinkedHashMap<>();
            for (StatRow row : snapshotChanges) {
                Long id = storedIds.get(row.key());
                if (id == null) {
                    inserts.add(row);
                } else {
                    updates.put(id, row.counters());
                }
            }
            return new SnapshotWrites(inserts, updates);
        }
    }

    /** What one write did, for the poll summary line. */
    public record WriteCounts(int newStatements, int snapshotUpdates, int intervals) {
    }

    private static final String LATEST_POLL_SQL =
            "SELECT polled_at, stats_reset FROM monitoring.poll ORDER BY polled_at DESC LIMIT 1";

    private static final String STORED_STATEMENTS_SQL = """
            SELECT id, userid, dbid, toplevel, queryid, last_calls, last_total_exec_time_ms, last_stats_since
            FROM monitoring.statement
            """;

    // first_seen_at and snapshot_at are the poll time (DB clock), like every other timestamp we store.
    private static final String INSERT_STATEMENT_SQL = """
            INSERT INTO monitoring.statement (userid, dbid, toplevel, queryid, rolname, query, first_seen_at,
                                              last_calls, last_total_exec_time_ms, last_stats_since, snapshot_at)
            VALUES (?::oid, ?::oid, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;

    // Only the snapshot columns: 002 grants UPDATE on exactly these, so identity, rolname and query cannot change.
    private static final String UPDATE_SNAPSHOT_SQL = """
            UPDATE monitoring.statement
            SET last_calls = ?, last_total_exec_time_ms = ?, last_stats_since = ?, snapshot_at = ?
            WHERE id = ?
            """;

    // No RETURNING and no ON CONFLICT: monitor_collector has INSERT only on query_interval (002).
    private static final String INSERT_INTERVAL_SQL = """
            INSERT INTO monitoring.query_interval (statement_id, interval_start, interval_end, calls, total_exec_time_ms)
            VALUES (?, ?, ?, ?, ?)
            """;

    // Ids of the statements this poll inserted: they are exactly the rows whose first_seen_at is this poll's time.
    private static final String NEW_STATEMENT_IDS_SQL = """
            SELECT id, userid, dbid, toplevel, queryid
            FROM monitoring.statement
            WHERE first_seen_at = ?
            """;

    // poll_interval_seconds comes from db/006; the table-level INSERT grant (002) covers it.
    private static final String INSERT_POLL_SQL = """
            INSERT INTO monitoring.poll (polled_at, stats_reset, dealloc, is_baseline, global_reset, intervals_written,
                                         poll_interval_seconds)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """;

    private MonitoringRepository() {
    }

    /** Loads the latest poll row and every statement's snapshot. Re-read on every poll; nothing is cached. */
    public static StoredState load(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            Instant polledAt = null;
            Instant statsReset = null;
            try (ResultSet rs = statement.executeQuery(LATEST_POLL_SQL)) {
                if (rs.next()) {
                    polledAt = Jdbc.instant(rs, "polled_at");
                    statsReset = Jdbc.instant(rs, "stats_reset");
                }
            }

            Map<StatKey, Long> ids = new HashMap<>();
            Map<StatKey, Counters> snapshot = new HashMap<>();
            try (ResultSet rs = statement.executeQuery(STORED_STATEMENTS_SQL)) {
                while (rs.next()) {
                    StatKey key = new StatKey(rs.getLong("userid"), rs.getLong("dbid"), rs.getBoolean("toplevel"),
                            rs.getLong("queryid"));
                    ids.put(key, rs.getLong("id"));
                    snapshot.put(key, new Counters(rs.getLong("last_calls"), rs.getDouble("last_total_exec_time_ms"),
                            Jdbc.instant(rs, "last_stats_since")));
                }
            }

            // No poll row means the next poll is the first one ever (baseline), whatever the statement table holds.
            PreviousState previous = polledAt == null ? null : new PreviousState(polledAt, statsReset, snapshot);
            return new StoredState(previous, ids);
        }
    }

    /** Writes one poll: new statements, snapshot updates, interval rows, then the poll row. */
    public static WriteCounts write(Connection connection, StatementsReader.Snapshot read, PollResult result,
                                    Map<StatKey, Long> storedIds, int pollIntervalSeconds) throws SQLException {
        SnapshotWrites writes = SnapshotWrites.of(result.snapshotChanges(), storedIds);
        insertStatements(connection, writes.inserts(), read.polledAt());
        updateSnapshots(connection, writes.updates(), read.polledAt());

        // New statements got their id from the identity column. Read just those ids back (same transaction, so our
        // own inserts are visible) rather than collecting generated keys from a batch, whose mapping is
        // driver-specific. A statement counted in full on its first poll needs its new id for its interval row.
        Map<StatKey, Long> ids = storedIds;
        if (!writes.inserts().isEmpty()) {
            ids = new HashMap<>(storedIds);
            ids.putAll(newStatementIds(connection, read.polledAt()));
        }
        insertIntervals(connection, result.deltas(), ids);

        insertPoll(connection, read, result, pollIntervalSeconds);
        return new WriteCounts(writes.inserts().size(), writes.updates().size(), result.deltas().size());
    }

    private static Map<StatKey, Long> newStatementIds(Connection connection, Instant polledAt) throws SQLException {
        Map<StatKey, Long> ids = new HashMap<>();
        try (PreparedStatement select = connection.prepareStatement(NEW_STATEMENT_IDS_SQL)) {
            Jdbc.setInstant(select, 1, polledAt);
            try (ResultSet rs = select.executeQuery()) {
                while (rs.next()) {
                    ids.put(new StatKey(rs.getLong("userid"), rs.getLong("dbid"), rs.getBoolean("toplevel"),
                            rs.getLong("queryid")), rs.getLong("id"));
                }
            }
        }
        return ids;
    }

    private static void insertStatements(Connection connection, List<StatRow> rows, Instant polledAt)
            throws SQLException {
        if (rows.isEmpty()) {
            return;
        }
        try (PreparedStatement insert = connection.prepareStatement(INSERT_STATEMENT_SQL)) {
            for (StatRow row : rows) {
                insert.setLong(1, row.key().userid());
                insert.setLong(2, row.key().dbid());
                insert.setBoolean(3, row.key().toplevel());
                insert.setLong(4, row.key().queryid());
                insert.setString(5, row.rolname());
                insert.setString(6, row.query()); // already redacted by StatementsReader
                Jdbc.setInstant(insert, 7, polledAt);
                insert.setLong(8, row.counters().calls());
                insert.setDouble(9, row.counters().totalExecTimeMs());
                Jdbc.setInstant(insert, 10, row.counters().statsSince());
                Jdbc.setInstant(insert, 11, polledAt);
                insert.addBatch();
            }
            insert.executeBatch();
        }
    }

    private static void updateSnapshots(Connection connection, Map<Long, Counters> updates, Instant polledAt)
            throws SQLException {
        if (updates.isEmpty()) {
            return;
        }
        try (PreparedStatement update = connection.prepareStatement(UPDATE_SNAPSHOT_SQL)) {
            for (Map.Entry<Long, Counters> entry : updates.entrySet()) {
                Counters counters = entry.getValue();
                update.setLong(1, counters.calls());
                update.setDouble(2, counters.totalExecTimeMs());
                Jdbc.setInstant(update, 3, counters.statsSince());
                Jdbc.setInstant(update, 4, polledAt);
                update.setLong(5, entry.getKey());
                update.addBatch();
            }
            update.executeBatch();
        }
    }

    private static void insertIntervals(Connection connection, List<IntervalDelta> deltas, Map<StatKey, Long> ids)
            throws SQLException {
        if (deltas.isEmpty()) {
            return;
        }
        try (PreparedStatement insert = connection.prepareStatement(INSERT_INTERVAL_SQL)) {
            for (IntervalDelta delta : deltas) {
                Long id = ids.get(delta.key());
                if (id == null) {
                    // Cannot happen: every delta's key is either stored already or in this poll's inserts.
                    // Failing rolls the whole poll back instead of silently losing an interval.
                    throw new IllegalStateException("no statement id for an interval (queryid "
                            + delta.key().queryid() + ")");
                }
                insert.setLong(1, id);
                Jdbc.setInstant(insert, 2, delta.intervalStart());
                Jdbc.setInstant(insert, 3, delta.intervalEnd());
                insert.setLong(4, delta.calls());
                insert.setDouble(5, delta.totalExecTimeMs());
                insert.addBatch();
            }
            insert.executeBatch();
        }
    }

    private static void insertPoll(Connection connection, StatementsReader.Snapshot read, PollResult result,
                                   int pollIntervalSeconds) throws SQLException {
        try (PreparedStatement insert = connection.prepareStatement(INSERT_POLL_SQL)) {
            Jdbc.setInstant(insert, 1, read.polledAt());
            Jdbc.setInstant(insert, 2, read.statsReset());
            insert.setLong(3, read.dealloc());
            insert.setBoolean(4, result.baseline());
            insert.setBoolean(5, result.globalReset());
            insert.setInt(6, result.deltas().size());
            insert.setInt(7, pollIntervalSeconds);
            insert.executeUpdate();
        }
    }
}
