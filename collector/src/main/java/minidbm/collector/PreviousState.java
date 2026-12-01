package minidbm.collector;

import java.time.Instant;
import java.util.Map;

/**
 * What the collector recorded at its previous successful poll, loaded from the database on every poll.
 *
 * @param polledAt   monitoring.poll.polled_at of the latest poll
 * @param statsReset pg_stat_statements_info.stats_reset seen at that poll
 * @param counters   the last snapshot per entry (monitoring.statement.last_* columns)
 */
public record PreviousState(Instant polledAt, Instant statsReset, Map<StatKey, Counters> counters) {

    public PreviousState {
        counters = Map.copyOf(counters); // immutable, so the calculator cannot change the caller's map
    }
}
