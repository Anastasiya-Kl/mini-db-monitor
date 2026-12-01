package minidbm.collector;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Optional;

/**
 * Checks at startup that pg_stat_statements can feed the collector: version 1.11 or newer (PostgreSQL 17), which adds
 * the per-entry stats_since column the reset logic relies on, in schema {@code extensions} (where StatementsReader
 * reads it, as on Supabase). The decision is the pure {@link #problem}; {@link #check} only reads the facts.
 */
public final class PgssSupport {

    // Catalog lookups only, so a missing object gives false instead of an error.
    private static final String FACTS_SQL = """
            SELECT (SELECT extversion FROM pg_extension WHERE extname = 'pg_stat_statements') AS version,
                   EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname = 'extensions' AND c.relname = 'pg_stat_statements_info') AS has_info,
                   EXISTS (SELECT 1 FROM pg_attribute a
                                    JOIN pg_class c ON c.oid = a.attrelid
                                    JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname = 'extensions' AND c.relname = 'pg_stat_statements'
                             AND a.attname = 'stats_since' AND NOT a.attisdropped) AS has_stats_since
            """;

    private PgssSupport() {
    }

    /** Reads the facts and returns the problem, if any. */
    public static Optional<String> check(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement();
             ResultSet rs = statement.executeQuery(FACTS_SQL)) {
            rs.next();
            return problem(rs.getString("version"), rs.getBoolean("has_info"), rs.getBoolean("has_stats_since"));
        }
    }

    /**
     * Empty when the collector can run, else one line saying what is wrong.
     *
     * @param version       pg_extension.extversion, or null when the extension is not installed
     * @param hasInfo       extensions.pg_stat_statements_info exists
     * @param hasStatsSince extensions.pg_stat_statements has the stats_since column
     */
    static Optional<String> problem(String version, boolean hasInfo, boolean hasStatsSince) {
        if (version == null) {
            return Optional.of("pg_stat_statements is not installed in this database; the collector needs version"
                    + " 1.11 or newer (PostgreSQL 17) in schema 'extensions'");
        }
        if (isOlderThan(version, 1, 11)) {
            return Optional.of("pg_stat_statements " + version + " is too old: the collector needs 1.11 or newer"
                    + " (PostgreSQL 17), which adds the stats_since column its reset detection relies on");
        }
        if (!hasInfo || !hasStatsSince) {
            return Optional.of("pg_stat_statements " + version + " is installed, but not as"
                    + " extensions.pg_stat_statements(_info) with a stats_since column, which the collector reads");
        }
        return Optional.empty();
    }

    /** "1.10" is older than 1.11; an unparsable version is not judged here (the column checks decide). */
    private static boolean isOlderThan(String version, int major, int minor) {
        String[] parts = version.split("\\.");
        try {
            int actualMajor = Integer.parseInt(parts[0]);
            int actualMinor = parts.length > 1 ? Integer.parseInt(parts[1]) : 0;
            return actualMajor < major || (actualMajor == major && actualMinor < minor);
        } catch (NumberFormatException e) {
            return false;
        }
    }
}
