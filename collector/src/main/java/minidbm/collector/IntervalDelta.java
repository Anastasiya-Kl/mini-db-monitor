package minidbm.collector;

import java.time.Instant;

/**
 * Work done by one entry between two polls: one future monitoring.query_interval row. calls is always > 0.
 */
public record IntervalDelta(StatKey key, Instant intervalStart, Instant intervalEnd, long calls,
                            double totalExecTimeMs) {

    /** Mean of this interval only. The DB computes the same value as a generated column. */
    public double meanExecTimeMs() {
        return totalExecTimeMs / calls;
    }
}
