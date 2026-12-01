package minidbm.collector;

import java.time.Instant;

/**
 * Cumulative counters of one entry, as pg_stat_statements reports them (they only grow until a reset).
 *
 * @param totalExecTimeMs total_exec_time; planning time is deliberately not included
 * @param statsSince      when this entry's counters started; it changes when the entry is reset or re-created
 */
public record Counters(long calls, double totalExecTimeMs, Instant statsSince) {
}
