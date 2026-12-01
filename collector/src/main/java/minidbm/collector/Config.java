package minidbm.collector;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Collector settings, read from environment variables only.
 *
 * <p>toString() is overridden because a record's generated toString() would print the password.
 */
public record Config(String jdbcUrl, String user, String password, int pollIntervalSeconds) {

    static final int DEFAULT_POLL_INTERVAL_SECONDS = 15;

    /**
     * Reads and validates every setting. Throws one IllegalArgumentException that lists every problem at once,
     * so a fresh setup doesn't have to be fixed one variable per restart.
     *
     * @param env usually System.getenv(); a Map so tests don't depend on the real environment
     */
    public static Config fromEnvironment(Map<String, String> env) {
        List<String> missing = new ArrayList<>();
        String jdbcUrl = required(env, "MONITOR_DB_URL", missing);
        String user = required(env, "MONITOR_DB_USER", missing);
        String password = required(env, "MONITOR_DB_PASSWORD", missing);

        List<String> problems = new ArrayList<>();
        if (!missing.isEmpty()) {
            problems.add("missing environment variable(s): " + String.join(", ", missing));
        }
        // Never echo the URL in these messages: a pasted DATABASE_URL contains the postgres password.
        if (jdbcUrl != null && !jdbcUrl.startsWith("jdbc:postgresql://")) {
            problems.add("MONITOR_DB_URL must start with jdbc:postgresql://");
        }
        if (jdbcUrl != null && (jdbcUrl.contains("@") || jdbcUrl.toLowerCase(Locale.ROOT).contains("password="))) {
            problems.add("MONITOR_DB_URL must not contain credentials; use MONITOR_DB_USER and MONITOR_DB_PASSWORD");
        }
        int pollIntervalSeconds = pollInterval(env.get("POLL_INTERVAL_SECONDS"), problems);

        if (!problems.isEmpty()) {
            throw new IllegalArgumentException("Invalid configuration:\n  - " + String.join("\n  - ", problems));
        }
        return new Config(jdbcUrl, user, password, pollIntervalSeconds);
    }

    /** Returns the trimmed value, or null (and records the name) when the variable is unset or blank. */
    private static String required(Map<String, String> env, String name, List<String> missing) {
        String value = env.get(name);
        if (value == null || value.isBlank()) {
            missing.add(name);
            return null;
        }
        return value.trim();
    }

    /** Unset or blank means the default; anything else must be a positive integer number of seconds. */
    private static int pollInterval(String raw, List<String> problems) {
        if (raw == null || raw.isBlank()) {
            return DEFAULT_POLL_INTERVAL_SECONDS;
        }
        try {
            int seconds = Integer.parseInt(raw.trim());
            if (seconds > 0) {
                return seconds;
            }
        } catch (NumberFormatException e) {
            // fall through to the problem below
        }
        problems.add("POLL_INTERVAL_SECONDS must be a positive integer (seconds), got '" + raw.trim() + "'");
        return DEFAULT_POLL_INTERVAL_SECONDS;
    }

    @Override
    public String toString() {
        return "Config[jdbcUrl=" + jdbcUrl + ", user=" + user + ", password=<hidden>, pollIntervalSeconds="
                + pollIntervalSeconds + "]";
    }
}
