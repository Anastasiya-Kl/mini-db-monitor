package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class MonitoringRepositoryTest {

    private static final Instant OLD_SINCE = Instant.parse("2026-01-01T09:30:00Z");
    private static final Instant NEW_SINCE = Instant.parse("2026-01-01T10:00:05Z");
    private static final StatKey ORDERS = new StatKey(10, 5, true, 111);
    private static final StatKey PRODUCTS = new StatKey(10, 5, true, 222);
    private static final StatKey REPORT = new StatKey(10, 5, true, 444);

    private static StatRow row(StatKey key, long calls, double totalMs, Instant since) {
        return new StatRow(key, "postgres", "SELECT ...", new Counters(calls, totalMs, since));
    }

    // The same merge as DeltaCalculatorTest.stateAfter: a changed row that is already stored gets only its
    // snapshot updated (by id; its identity, role and text stay as first stored), a row seen for the first time is
    // inserted once, and a stored row that did not change is not touched at all.
    @Test
    void snapshotChanges_splitIntoInsertsForNewAndUpdatesForStoredRows() {
        Map<StatKey, Long> storedIds = Map.of(ORDERS, 1L, PRODUCTS, 2L);
        StatRow ordersChanged = row(ORDERS, 14, 160.0, OLD_SINCE);
        StatRow reportNew = row(REPORT, 2, 900.0, NEW_SINCE);

        MonitoringRepository.SnapshotWrites writes =
                MonitoringRepository.SnapshotWrites.of(List.of(ordersChanged, reportNew), storedIds);

        assertEquals(List.of(reportNew), writes.inserts());
        assertEquals(Map.of(1L, ordersChanged.counters()), writes.updates()); // PRODUCTS (id 2) untouched
    }

    // No snapshot changes (an idle poll) means no statement writes at all.
    @Test
    void noSnapshotChanges_meansNoWrites() {
        MonitoringRepository.SnapshotWrites writes =
                MonitoringRepository.SnapshotWrites.of(List.of(), Map.of(ORDERS, 1L));

        assertTrue(writes.inserts().isEmpty());
        assertTrue(writes.updates().isEmpty());
    }
}
