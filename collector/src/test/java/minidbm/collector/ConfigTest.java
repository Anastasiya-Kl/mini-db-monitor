package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ConfigTest {

    private static final String SECRET = "s3cr3t-password-value";

    private static Map<String, String> validEnv() {
        Map<String, String> env = new HashMap<>();
        env.put("MONITOR_DB_URL", "jdbc:postgresql://pooler.example.com:5432/postgres?sslmode=require");
        env.put("MONITOR_DB_USER", "monitor_collector.projectref");
        env.put("MONITOR_DB_PASSWORD", SECRET);
        return env;
    }

    @Test
    void readsAllValuesAndDefaultsPollIntervalTo15() {
        Config config = Config.fromEnvironment(validEnv());

        assertEquals("jdbc:postgresql://pooler.example.com:5432/postgres?sslmode=require", config.jdbcUrl());
        assertEquals("monitor_collector.projectref", config.user());
        assertEquals(SECRET, config.password());
        assertEquals(15, config.pollIntervalSeconds());
    }

    @Test
    void readsPollInterval() {
        Map<String, String> env = validEnv();
        env.put("POLL_INTERVAL_SECONDS", " 30 ");

        assertEquals(30, Config.fromEnvironment(env).pollIntervalSeconds());
    }

    @Test
    void blankPollIntervalMeansDefault() {
        Map<String, String> env = validEnv();
        env.put("POLL_INTERVAL_SECONDS", "");

        assertEquals(15, Config.fromEnvironment(env).pollIntervalSeconds());
    }

    @Test
    void listsEveryMissingVariableInOneMessage() {
        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> Config.fromEnvironment(Map.of()));

        assertTrue(e.getMessage().contains("MONITOR_DB_URL"), e.getMessage());
        assertTrue(e.getMessage().contains("MONITOR_DB_USER"), e.getMessage());
        assertTrue(e.getMessage().contains("MONITOR_DB_PASSWORD"), e.getMessage());
    }

    @Test
    void blankValueCountsAsMissing() {
        Map<String, String> env = validEnv();
        env.put("MONITOR_DB_PASSWORD", "   ");

        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> Config.fromEnvironment(env));
        assertTrue(e.getMessage().contains("MONITOR_DB_PASSWORD"), e.getMessage());
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "-5", "abc", "15s", "1.5", "99999999999"})
    void rejectsInvalidPollInterval(String value) {
        Map<String, String> env = validEnv();
        env.put("POLL_INTERVAL_SECONDS", value);

        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> Config.fromEnvironment(env));
        assertTrue(e.getMessage().contains("POLL_INTERVAL_SECONDS"), e.getMessage());
    }

    @Test
    void reportsMissingVariablesAndInvalidIntervalTogether() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> Config.fromEnvironment(Map.of("POLL_INTERVAL_SECONDS", "0")));

        assertTrue(e.getMessage().contains("MONITOR_DB_URL"), e.getMessage());
        assertTrue(e.getMessage().contains("POLL_INTERVAL_SECONDS"), e.getMessage());
    }

    @Test
    void rejectsNonJdbcUrl() {
        Map<String, String> env = validEnv();
        env.put("MONITOR_DB_URL", "postgresql://pooler.example.com:5432/postgres");

        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> Config.fromEnvironment(env));
        assertTrue(e.getMessage().contains("jdbc:postgresql://"), e.getMessage());
    }

    @ParameterizedTest
    @ValueSource(strings = {
            // A pasted DATABASE_URL: the password is in the user-info part.
            "jdbc:postgresql://postgres.ref:" + SECRET + "@pooler.example.com:5432/postgres",
            "jdbc:postgresql://pooler.example.com:5432/postgres?password=" + SECRET,
            "jdbc:postgresql://pooler.example.com:5432/postgres?PassWord=" + SECRET})
    void rejectsCredentialsInUrlWithoutEchoingThem(String url) {
        Map<String, String> env = validEnv();
        env.put("MONITOR_DB_URL", url);

        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> Config.fromEnvironment(env));
        assertTrue(e.getMessage().contains("MONITOR_DB_URL"), e.getMessage());
        assertFalse(e.getMessage().contains(SECRET), "the error message must not echo the URL");
    }

    @Test
    void toStringNeverContainsPassword() {
        Config config = Config.fromEnvironment(validEnv());

        assertFalse(config.toString().contains(SECRET), config.toString());
        assertTrue(config.toString().contains("monitor_collector.projectref"), config.toString());
    }
}
