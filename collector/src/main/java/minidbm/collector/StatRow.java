package minidbm.collector;

/**
 * One entry read from pg_stat_statements in the current poll.
 *
 * <p>rolname and query are only carried through (the repository needs them to insert a new statement);
 * DeltaCalculator never looks at them.
 */
public record StatRow(StatKey key, String rolname, String query, Counters counters) {
}
