package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

class DeltaCalculatorTest {

    // Timeline on the DB clock. The two polls are 15 s apart.
    private static final Instant STATS_RESET = Instant.parse("2026-01-01T09:00:00Z"); // last global reset, long ago
    private static final Instant OLD_SINCE = Instant.parse("2026-01-01T09:30:00Z");   // entry created long before
    private static final Instant PREV_POLL = Instant.parse("2026-01-01T10:00:00Z");
    private static final Instant NEW_SINCE = Instant.parse("2026-01-01T10:00:05Z");   // entry (re)created between polls
    private static final Instant NOW_POLL = Instant.parse("2026-01-01T10:00:15Z");

    // Two different queries run by user 10 (postgres) in database 5.
    private static final StatKey ORDERS = new StatKey(10, 5, true, 111);
    private static final StatKey PRODUCTS = new StatKey(10, 5, true, 222);

    // A normal interval is the work done between the two polls, and its mean must describe only that work,
    // not everything since the last reset (which would hide a recent slowdown).
    @Test
    void normalInterval_deltaIsCurrentMinusPrevious() {
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 14, 160.0, OLD_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(4, delta.calls());
        assertEquals(60.0, delta.totalExecTimeMs());
        assertEquals(15.0, delta.meanExecTimeMs()); // 60 / 4; the cumulative mean 160 / 14 would say ~11.4
        assertFalse(result.baseline());
        assertFalse(result.globalReset());
        assertEquals(List.of(row(ORDERS, 14, 160.0, OLD_SINCE)), result.snapshotChanges());
    }

    // On the very first poll the counters cover an unknown period (maybe days), so putting them into one
    // 15-second interval would draw a fake spike; we only remember them as the starting point.
    @Test
    void firstPollEver_isBaselineWithoutDeltas() {
        List<StatRow> current = List.of(row(ORDERS, 10, 100.0, OLD_SINCE), row(PRODUCTS, 50, 25.0, OLD_SINCE));

        PollResult result = DeltaCalculator.compute(null, NOW_POLL, STATS_RESET, current);

        assertTrue(result.baseline());
        assertFalse(result.globalReset());
        assertTrue(result.deltas().isEmpty());
        assertEquals(current, result.snapshotChanges());
    }

    // The entry was created after our previous poll, so every call it has counted happened in this interval.
    @Test
    void newStatementCreatedAfterPreviousPoll_countsInFull() {
        PreviousState prev = previous(Map.of());

        PollResult result = poll(prev, row(ORDERS, 3, 30.0, NEW_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(3, delta.calls());
        assertEquals(30.0, delta.totalExecTimeMs());
        assertEquals(List.of(row(ORDERS, 3, 30.0, NEW_SINCE)), result.snapshotChanges());
    }

    // The entry already existed at our previous poll but we never recorded it, so we can't tell how much of its
    // count is recent; we remember it as a starting point instead of guessing.
    @Test
    void newStatementCreatedBeforePreviousPoll_isBaselinedWithoutDelta() {
        PreviousState prev = previous(Map.of());

        PollResult result = poll(prev, row(ORDERS, 500, 5000.0, OLD_SINCE));

        assertTrue(result.deltas().isEmpty());
        assertEquals(List.of(row(ORDERS, 500, 5000.0, OLD_SINCE)), result.snapshotChanges());
    }

    // After a global reset every counter restarted from zero after our previous poll, so the current values are
    // exactly the work since the reset; subtracting the old values would give negative or too-small numbers.
    @Test
    void globalReset_usesCurrentCountersAsDelta() {
        Instant newStatsReset = Instant.parse("2026-01-01T10:00:05Z");
        // statsSince is deliberately left unchanged, so only the stats_reset change can explain the result.
        PreviousState prev = previous(Map.of(
                ORDERS, counters(10, 100.0, OLD_SINCE),
                PRODUCTS, counters(4, 2.0, OLD_SINCE)));

        PollResult result = DeltaCalculator.compute(prev, NOW_POLL, newStatsReset, List.of(
                row(ORDERS, 2, 20.0, OLD_SINCE),    // lower than before
                row(PRODUCTS, 6, 3.0, OLD_SINCE))); // higher than before, but still counted from zero

        assertTrue(result.globalReset());
        Map<StatKey, IntervalDelta> deltas = byKey(result);
        assertEquals(2, deltas.get(ORDERS).calls());
        assertEquals(20.0, deltas.get(ORDERS).totalExecTimeMs());
        assertEquals(6, deltas.get(PRODUCTS).calls());   // not 6 - 4 = 2
        assertEquals(3.0, deltas.get(PRODUCTS).totalExecTimeMs());
        assertEquals(List.of(row(ORDERS, 2, 20.0, OLD_SINCE), row(PRODUCTS, 6, 3.0, OLD_SINCE)),
                result.snapshotChanges());
    }

    // A global reset and a statement seen for the first time in the same poll: the known statement restarted from
    // zero and the new one was created after the reset, so both count in full, and neither is mistaken for a
    // baseline (the reset is after our previous poll, so everything after it is new work).
    @Test
    void globalResetAndFirstSeenStatement_inTheSamePoll_bothCountInFull() {
        Instant newStatsReset = Instant.parse("2026-01-01T10:00:05Z");
        Instant createdAfterReset = Instant.parse("2026-01-01T10:00:08Z");
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = DeltaCalculator.compute(prev, NOW_POLL, newStatsReset, List.of(
                row(ORDERS, 3, 30.0, newStatsReset),          // known: re-created by the reset
                row(PRODUCTS, 5, 2.5, createdAfterReset)));  // first seen: created after the reset

        assertTrue(result.globalReset());
        assertFalse(result.baseline());
        Map<StatKey, IntervalDelta> deltas = byKey(result);
        assertEquals(3, deltas.get(ORDERS).calls());
        assertEquals(30.0, deltas.get(ORDERS).totalExecTimeMs());
        assertEquals(5, deltas.get(PRODUCTS).calls());
        assertEquals(2.5, deltas.get(PRODUCTS).totalExecTimeMs());
        assertEquals(List.of(row(ORDERS, 3, 30.0, newStatsReset), row(PRODUCTS, 5, 2.5, createdAfterReset)),
                result.snapshotChanges());
    }

    // polledAt is taken just BEFORE the pg_stat_statements scan, so an entry created during the scan has a
    // stats_since a few ms AFTER polledAt. The scan saw it, so its calls belong in this interval, counted in full:
    // first seen, and re-created after a global reset. The next poll then subtracts, so nothing counts twice.
    @Test
    void entryCreatedDuringTheRead_statsSinceAfterPolledAt_countsInFull() {
        Instant newStatsReset = Instant.parse("2026-01-01T10:00:05Z");
        Instant duringRead = NOW_POLL.plusNanos(7_600_000); // 7.6 ms after polledAt
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = DeltaCalculator.compute(prev, NOW_POLL, newStatsReset, List.of(
                row(ORDERS, 1, 15_650.0, duringRead),   // known: re-created after the global reset
                row(PRODUCTS, 1, 0.5, duringRead)));    // first seen

        assertTrue(result.globalReset());
        Map<StatKey, IntervalDelta> deltas = byKey(result);
        assertEquals(1, deltas.get(ORDERS).calls());
        assertEquals(15_650.0, deltas.get(ORDERS).totalExecTimeMs());
        assertEquals(1, deltas.get(PRODUCTS).calls());
        assertEquals(0.5, deltas.get(PRODUCTS).totalExecTimeMs());
        assertEquals(NOW_POLL, deltas.get(ORDERS).intervalEnd()); // the interval ends before the entry's stats_since

        Instant nextPoll = Instant.parse("2026-01-01T10:00:30Z");
        PollResult next = DeltaCalculator.compute(stateAfter(prev, NOW_POLL, newStatsReset, result), nextPoll,
                newStatsReset, List.of(row(ORDERS, 3, 15_700.0, duringRead), row(PRODUCTS, 1, 0.5, duringRead)));
        IntervalDelta followUp = single(next.deltas());
        assertEquals(2, followUp.calls()); // 3 - 1: a normal delta, not counted in full again
        assertEquals(50.0, followUp.totalExecTimeMs());
    }

    // A changed stats_since means this one entry was reset or evicted and re-created after our previous poll, so it
    // counted again from zero; the new count being higher than the old one doesn't make subtracting right.
    @Test
    void entryRecreated_usesCurrentCountersAsDeltaEvenIfCallsGrew() {
        PreviousState prev = previous(Map.of(ORDERS, counters(5, 50.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 8, 80.0, NEW_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(8, delta.calls()); // not 8 - 5 = 3
        assertEquals(80.0, delta.totalExecTimeMs());
        assertFalse(result.globalReset());
        assertEquals(List.of(row(ORDERS, 8, 80.0, NEW_SINCE)), result.snapshotChanges()); // with the new stats_since
    }

    // The new snapshot (with the new stats_since) must be stored after a re-created entry is counted; otherwise the
    // next poll would see the old stats_since again, treat the entry as re-created once more and count it twice.
    @Test
    void afterRecreatedEntry_nextPollIsNormalDelta() {
        Instant nextPoll = Instant.parse("2026-01-01T10:00:30Z");
        PreviousState prev = previous(Map.of(ORDERS, counters(5, 50.0, OLD_SINCE)));
        PollResult first = poll(prev, row(ORDERS, 8, 80.0, NEW_SINCE));
        assertEquals(8, single(first.deltas()).calls());

        PreviousState afterFirst = stateAfter(prev, NOW_POLL, STATS_RESET, first);
        PollResult second = DeltaCalculator.compute(afterFirst, nextPoll, STATS_RESET,
                List.of(row(ORDERS, 11, 110.0, NEW_SINCE)));

        IntervalDelta delta = single(second.deltas());
        assertEquals(3, delta.calls()); // 11 - 8, not 11 again
        assertEquals(30.0, delta.totalExecTimeMs());
        assertEquals(NOW_POLL, delta.intervalStart());
        assertEquals(nextPoll, delta.intervalEnd());
    }

    // Cumulative counters only go down through a reset, so a decrease is treated as one even when stats_since
    // didn't show it; this safety net means a delta can never be negative.
    @Test
    void countersDecreased_usesCurrentCountersAsDelta() {
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 4, 40.0, OLD_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(4, delta.calls());
        assertEquals(40.0, delta.totalExecTimeMs());
        assertEquals(List.of(row(ORDERS, 4, 40.0, OLD_SINCE)), result.snapshotChanges());
    }

    // Total time also only goes down through a reset, even if calls happen to be higher now; subtracting would give
    // a negative time, which the DB CHECK rejects, and the poll would then fail again every time.
    @Test
    void totalTimeDecreasedWhileCallsGrew_usesCurrentCountersAsDelta() {
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 12, 30.0, OLD_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(12, delta.calls());
        assertEquals(30.0, delta.totalExecTimeMs());
        assertEquals(List.of(row(ORDERS, 12, 30.0, OLD_SINCE)), result.snapshotChanges());
    }

    // Most queries are idle in most intervals: a zero row costs space and has no defined mean, and since nothing
    // changed, the stored snapshot is already correct.
    @Test
    void noCallsInInterval_writesNothing() {
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 10, 100.0, OLD_SINCE));

        assertTrue(result.deltas().isEmpty());
        assertTrue(result.snapshotChanges().isEmpty());
    }

    // An entry can vanish between polls (evicted or reset); there is nothing to count for it now, and if it comes
    // back, its new stats_since triggers the re-created rule.
    @Test
    void statementMissingFromCurrentRead_isIgnored() {
        PreviousState prev = previous(Map.of(
                ORDERS, counters(10, 100.0, OLD_SINCE),
                PRODUCTS, counters(50, 25.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 12, 120.0, OLD_SINCE));

        assertEquals(Set.of(ORDERS), byKey(result).keySet());
        assertEquals(List.of(row(ORDERS, 12, 120.0, OLD_SINCE)), result.snapshotChanges());
    }

    // The same queryid can belong to different users, or run both top-level and nested; pg_stat_statements keeps
    // separate counters for each, so matching on queryid alone would subtract unrelated numbers.
    @Test
    void sameQueryidForDifferentUserOrLevel_areSeparateStreams() {
        StatKey postgresTop = new StatKey(10, 5, true, 111);
        StatKey otherUserTop = new StatKey(20, 5, true, 111);
        StatKey postgresNested = new StatKey(10, 5, false, 111);
        PreviousState prev = previous(Map.of(
                postgresTop, counters(10, 10.0, OLD_SINCE),
                otherUserTop, counters(100, 100.0, OLD_SINCE),
                postgresNested, counters(1000, 1000.0, OLD_SINCE)));

        PollResult result = poll(prev,
                row(postgresTop, 12, 12.0, OLD_SINCE),
                row(otherUserTop, 103, 103.0, OLD_SINCE),
                row(postgresNested, 1004, 1004.0, OLD_SINCE));

        Map<StatKey, IntervalDelta> deltas = byKey(result);
        assertEquals(2, deltas.get(postgresTop).calls());
        assertEquals(3, deltas.get(otherUserTop).calls());
        assertEquals(4, deltas.get(postgresNested).calls());
    }

    // Each interval starts exactly where the previous one ended (both DB timestamps), so intervals never overlap
    // or leave gaps, and after an outage one row honestly covers the whole gap.
    @Test
    void intervalBounds_arePreviousAndCurrentPollTimes() {
        PreviousState prev = previous(Map.of(ORDERS, counters(10, 100.0, OLD_SINCE)));

        PollResult result = poll(prev, row(ORDERS, 11, 110.0, OLD_SINCE));

        IntervalDelta delta = single(result.deltas());
        assertEquals(PREV_POLL, delta.intervalStart());
        assertEquals(NOW_POLL, delta.intervalEnd());
    }

    // Each entry is judged on its own: one poll mixes ordinary, new, idle and vanished entries, and none of them
    // may change another's result.
    @Test
    void mixedPoll_eachEntryGetsItsOwnResult() {
        StatKey customers = new StatKey(10, 5, true, 333); // missing from the current read
        StatKey report = new StatKey(10, 5, true, 444);    // created between the polls
        PreviousState prev = previous(Map.of(
                ORDERS, counters(10, 100.0, OLD_SINCE),
                PRODUCTS, counters(50, 25.0, OLD_SINCE),
                customers, counters(7, 70.0, OLD_SINCE)));

        PollResult result = poll(prev,
                row(ORDERS, 14, 160.0, OLD_SINCE),  // ordinary: 4 calls, 60 ms
                row(PRODUCTS, 50, 25.0, OLD_SINCE), // unchanged: nothing
                row(report, 2, 900.0, NEW_SINCE));  // new: counted in full

        Map<StatKey, IntervalDelta> deltas = byKey(result);
        assertEquals(Set.of(ORDERS, report), deltas.keySet());
        assertEquals(4, deltas.get(ORDERS).calls());
        assertEquals(60.0, deltas.get(ORDERS).totalExecTimeMs());
        assertEquals(2, deltas.get(report).calls());
        assertEquals(900.0, deltas.get(report).totalExecTimeMs());
        assertEquals(Set.of(row(ORDERS, 14, 160.0, OLD_SINCE), row(report, 2, 900.0, NEW_SINCE)),
                Set.copyOf(result.snapshotChanges()));
        assertFalse(result.globalReset());
    }

    // ---- helpers ----

    /** What the repository saves after a poll: the old snapshot, overwritten by this poll's snapshot changes. */
    private static PreviousState stateAfter(PreviousState prev, Instant polledAt, Instant statsReset,
                                            PollResult result) {
        Map<StatKey, Counters> counters = new HashMap<>(prev.counters());
        result.snapshotChanges().forEach(r -> counters.put(r.key(), r.counters()));
        return new PreviousState(polledAt, statsReset, counters);
    }

    private static Counters counters(long calls, double totalExecTimeMs, Instant statsSince) {
        return new Counters(calls, totalExecTimeMs, statsSince);
    }

    private static StatRow row(StatKey key, long calls, double totalExecTimeMs, Instant statsSince) {
        return new StatRow(key, "postgres", "SELECT ...", counters(calls, totalExecTimeMs, statsSince));
    }

    /** State saved by the previous poll at PREV_POLL, with no global reset since STATS_RESET. */
    private static PreviousState previous(Map<StatKey, Counters> counters) {
        return new PreviousState(PREV_POLL, STATS_RESET, counters);
    }

    /** A poll at NOW_POLL where stats_reset is unchanged. */
    private static PollResult poll(PreviousState prev, StatRow... current) {
        return DeltaCalculator.compute(prev, NOW_POLL, STATS_RESET, List.of(current));
    }

    private static IntervalDelta single(List<IntervalDelta> deltas) {
        assertEquals(1, deltas.size(), deltas::toString);
        return deltas.get(0);
    }

    private static Map<StatKey, IntervalDelta> byKey(PollResult result) {
        return result.deltas().stream().collect(Collectors.toMap(IntervalDelta::key, d -> d));
    }
}
