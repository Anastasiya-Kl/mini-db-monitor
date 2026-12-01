package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

class CollectorTest {

    private static final Instant SINCE = Instant.parse("2026-01-01T09:30:00Z");

    private static StatRow row(long queryid, String query) {
        return new StatRow(new StatKey(10, 5, true, queryid), "supabase_admin", query, new Counters(1, 1.0, SINCE));
    }

    // Fail closed per row, not per poll: a row whose text still holds a password hash after redaction is dropped,
    // so it is never stored, while every other row of the same poll is still collected (the monitor stays useful).
    @Test
    void rowWithPasswordHash_isDroppedAndTheRestIsKept() {
        StatRow normal = row(1, "SELECT * FROM orders WHERE id = $1");
        StatRow redacted = row(2, "ALTER USER app PASSWORD '<redacted>'");
        StatRow leaked = row(3, "ALTER USER app PASSWORD $$SCRAM-SHA-256$4096:c2FsdA==$c3RvcmVk:c2VydmVy$$");
        StatRow alsoNormal = row(4, "SELECT md5(email) FROM customers");

        Collector.Filtered result = Collector.withoutPasswordHashes(List.of(normal, redacted, leaked, alsoNormal));

        assertEquals(List.of(normal, redacted, alsoNormal), result.kept()); // order preserved
        assertEquals(List.of(leaked), result.dropped());
    }

    // Nothing to drop is the normal case and must cost nothing: every row is kept.
    @Test
    void noPasswordHash_keepsEveryRow() {
        List<StatRow> rows = List.of(row(1, "SELECT 1"), row(2, "SELECT 2"));

        Collector.Filtered result = Collector.withoutPasswordHashes(rows);

        assertEquals(rows, result.kept());
        assertTrue(result.dropped().isEmpty());
    }
}
