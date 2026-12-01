package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Optional;
import org.junit.jupiter.api.Test;

class PgssSupportTest {

    // Supabase today: PostgreSQL 17 with pg_stat_statements 1.11 in schema extensions.
    @Test
    void version111WithBothObjects_isSupported() {
        assertEquals(Optional.empty(), PgssSupport.problem("1.11", true, true));
        assertEquals(Optional.empty(), PgssSupport.problem("1.12", true, true));
        assertEquals(Optional.empty(), PgssSupport.problem("2.0", true, true));
    }

    // PostgreSQL 14-16 ship 1.9-1.10: no stats_since, so a per-entry reset could not be told apart.
    @Test
    void olderVersion_isRejectedWithTheVersionInTheMessage() {
        String message = PgssSupport.problem("1.10", true, false).orElseThrow();
        assertTrue(message.contains("1.10 is too old"), message);
        assertTrue(message.contains("1.11"), message);
        // The version decides even if the columns happened to look right.
        assertTrue(PgssSupport.problem("1.9", true, true).isPresent());
    }

    @Test
    void notInstalled_isRejected() {
        assertTrue(PgssSupport.problem(null, false, false).orElseThrow().contains("not installed"));
    }

    // Installed and new enough, but somewhere StatementsReader doesn't read it (another schema).
    @Test
    void newEnoughButNotInSchemaExtensions_isRejected() {
        assertTrue(PgssSupport.problem("1.11", false, false).orElseThrow().contains("extensions.pg_stat_statements"));
        assertTrue(PgssSupport.problem("1.11", true, false).isPresent());
    }

    // An unusual version string is not guessed at: the catalog facts decide.
    @Test
    void unparsableVersion_isJudgedByTheColumns() {
        assertEquals(Optional.empty(), PgssSupport.problem("1.11beta", true, true));
        assertTrue(PgssSupport.problem("1.11beta", true, false).isPresent());
    }
}
