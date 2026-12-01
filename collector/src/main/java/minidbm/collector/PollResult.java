package minidbm.collector;

import java.util.List;

/**
 * Output of DeltaCalculator for one poll.
 *
 * @param baseline        true on the first poll ever: snapshot only, no deltas
 * @param globalReset     pg_stat_statements_info.stats_reset changed since the previous poll
 * @param deltas          interval rows to insert (only entries with calls in this interval)
 * @param snapshotChanges current rows whose snapshot must be inserted or updated (new, or counters changed)
 */
public record PollResult(boolean baseline, boolean globalReset, List<IntervalDelta> deltas,
                         List<StatRow> snapshotChanges) {

    public PollResult {
        deltas = List.copyOf(deltas);
        snapshotChanges = List.copyOf(snapshotChanges);
    }
}
