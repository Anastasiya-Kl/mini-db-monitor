package minidbm.collector;

/**
 * Identity of one pg_stat_statements entry. Since PG 14 the same queryid can exist for several users, databases,
 * and as both a top-level and a nested statement; each of those has its own counters, so queryid alone is not a key.
 *
 * @param userid  pg_roles.oid (an unsigned 32-bit oid, hence long)
 * @param dbid    pg_database.oid
 */
public record StatKey(long userid, long dbid, boolean toplevel, long queryid) {
}
