package minidbm.collector;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Turns cumulative pg_stat_statements counters into per-interval deltas. Pure: no database, no clock, no I/O.
 * Rules 1-6 are marked in the code below.
 */
public final class DeltaCalculator {

    /** Calls and execution time done by one entry within one interval. */
    private record Work(long calls, double totalExecTimeMs) {
    }

    /** Nothing we can attribute to this interval; rule 5 then drops it. */
    private static final Work NONE = new Work(0, 0.0);

    private DeltaCalculator() {
    }

    /**
     * @param prev       state saved by the previous poll, or null if the collector has never polled
     * @param polledAt   DB clock_timestamp() of this poll; becomes the end of every interval
     * @param statsReset pg_stat_statements_info.stats_reset read in this poll
     * @param current    every entry read in this poll
     */
    public static PollResult compute(PreviousState prev, Instant polledAt, Instant statsReset,
                                     List<StatRow> current) {
        // Rule 1: first poll ever. The counters span an unknown period, so they only become the baseline.
        if (prev == null) {
            return new PollResult(true, false, List.of(), current);
        }

        boolean globalReset = !Objects.equals(statsReset, prev.statsReset());
        List<IntervalDelta> deltas = new ArrayList<>();
        List<StatRow> snapshotChanges = new ArrayList<>();

        // Entries that are in prev but not in current (evicted) are simply not visited.
        for (StatRow row : current) {
            Counters before = prev.counters().get(row.key()); // null = first time we see this entry
            Counters now = row.counters();

            Work work = workSincePreviousPoll(before, now, globalReset, prev.polledAt());
            // Rule 5: zero-call intervals are not stored.
            if (work.calls() > 0) {
                deltas.add(new IntervalDelta(row.key(), prev.polledAt(), polledAt, work.calls(),
                        work.totalExecTimeMs()));
            }
            // Rule 6: store the snapshot whenever it differs from the saved one, including a new stats_since after
            // a reset; otherwise the next poll would see the reset again and count it twice.
            if (!now.equals(before)) {
                snapshotChanges.add(row);
            }
        }
        return new PollResult(false, globalReset, deltas, snapshotChanges);
    }

    private static Work workSincePreviousPoll(Counters before, Counters now, boolean globalReset,
                                              Instant prevPolledAt) {
        // Rule 2: first seen. Created after our previous poll → all of it is new. Otherwise we can't tell how much
        // is recent, so it only becomes the baseline.
        if (before == null) {
            return now.statsSince().isAfter(prevPolledAt) ? asWork(now) : NONE;
        }

        // Rule 3: the counters restarted from zero after our previous poll, so the current values are the work
        // since then. Work between our previous poll and the reset is lost (accepted, documented undercount).
        boolean restarted = globalReset
                || !now.statsSince().equals(before.statsSince())   // this entry was reset or evicted and re-created
                || now.calls() < before.calls()                     // safety net: cumulative counters never shrink
                || now.totalExecTimeMs() < before.totalExecTimeMs();
        if (restarted) {
            return asWork(now);
        }

        // Rule 4: normal interval.
        return new Work(now.calls() - before.calls(), now.totalExecTimeMs() - before.totalExecTimeMs());
    }

    private static Work asWork(Counters counters) {
        return new Work(counters.calls(), counters.totalExecTimeMs());
    }
}
