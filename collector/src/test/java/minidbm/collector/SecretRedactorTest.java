package minidbm.collector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.Test;

class SecretRedactorTest {

    // Fake verifiers with the real formats (base64 of "salt", "stored", "server"; 32 hex digits).
    private static final String FAKE_SCRAM = "SCRAM-SHA-256$4096:c2FsdA==$c3RvcmVk:c2VydmVy";
    private static final String FAKE_MD5 = "md50123456789abcdef0123456789abcdef";

    private static String redact(String query) {
        return SecretRedactor.redact(query);
    }

    // A role password is the string literal after PASSWORD; the keyword stays so the statement is still readable.
    @Test
    void passwordLiteral_isRedacted() {
        assertEquals("ALTER ROLE app PASSWORD '<redacted>'", redact("ALTER ROLE app PASSWORD 'hunter2'"));
    }

    // ENCRYPTED is an older, optional word in front of PASSWORD; the literal after it is still the secret.
    @Test
    void encryptedPassword_isRedacted() {
        assertEquals("CREATE ROLE app LOGIN ENCRYPTED PASSWORD '<redacted>'",
                redact("CREATE ROLE app LOGIN ENCRYPTED PASSWORD 'hunter2'"));
    }

    // SQL keywords are case-insensitive, so lowercase or mixed-case PASSWORD sets a password just the same.
    @Test
    void passwordKeywordInAnyCase_isRedacted() {
        assertEquals("alter role app password '<redacted>'", redact("alter role app password 'hunter2'"));
        assertEquals("Alter Role app PassWord '<redacted>'", redact("Alter Role app PassWord 'hunter2'"));
    }

    // A quote inside a password is written as two quotes; stopping at the first one would leak the rest.
    @Test
    void doubledQuoteInsidePassword_isFullyRedacted() {
        String result = redact("ALTER ROLE app PASSWORD 'ab''cd'");

        assertEquals("ALTER ROLE app PASSWORD '<redacted>'", result);
        assertFalse(result.contains("cd"), result);
    }

    // In an E'...' string a backslash escapes the quote, so \' does not end the literal (and '' still works too).
    @Test
    void escapeStringPassword_isFullyRedacted() {
        assertEquals("ALTER ROLE app PASSWORD '<redacted>'", redact("ALTER ROLE app PASSWORD E'ab\\'cd'"));
        assertEquals("ALTER ROLE app PASSWORD '<redacted>'", redact("ALTER ROLE app PASSWORD e'ab''cd'"));
    }

    // These are the exact shapes found in pg_stat_statements on Supabase (with fake verifiers here).
    @Test
    void supabaseVerifierShapes_areRedacted() {
        String quotedRole = redact("ALTER USER \"monitor_collector\" PASSWORD '" + FAKE_SCRAM + "'");
        String withLogin = redact("ALTER USER pgbouncer WITH LOGIN PASSWORD '" + FAKE_SCRAM + "'");
        String legacyMd5 = redact("ALTER USER legacy PASSWORD '" + FAKE_MD5 + "'");

        assertEquals("ALTER USER \"monitor_collector\" PASSWORD '<redacted>'", quotedRole);
        assertEquals("ALTER USER pgbouncer WITH LOGIN PASSWORD '<redacted>'", withLogin);
        assertEquals("ALTER USER legacy PASSWORD '<redacted>'", legacyMd5);
        assertFalse(SecretRedactor.containsPasswordHash(quotedRole + withLogin + legacyMd5));
    }

    // A connection string inside a literal carries its own password=; only that value is hidden, so host and
    // dbname stay visible for whoever reads the statement.
    @Test
    void conninfoPasswordInsideLiteral_isRedacted() {
        assertEquals("CREATE SUBSCRIPTION sub CONNECTION 'host=x password=<redacted> dbname=y' PUBLICATION pub",
                redact("CREATE SUBSCRIPTION sub CONNECTION 'host=x password=secret dbname=y' PUBLICATION pub"));
    }

    // A conninfo value may itself be quoted; inside the SQL literal those quotes appear doubled.
    @Test
    void quotedConninfoPasswordInsideLiteral_isRedacted() {
        assertEquals("ALTER SUBSCRIPTION sub CONNECTION 'host=x password=<redacted> dbname=y'",
                redact("ALTER SUBSCRIPTION sub CONNECTION 'host=x password=''my secret'' dbname=y'"));
    }

    // The URI form of a connection string keeps the password between "user:" and "@".
    @Test
    void uriPasswordInsideLiteral_isRedacted() {
        assertEquals("CREATE SUBSCRIPTION sub CONNECTION 'postgresql://rep:<redacted>@x:5432/y' PUBLICATION pub",
                redact("CREATE SUBSCRIPTION sub CONNECTION 'postgresql://rep:secret@x:5432/y' PUBLICATION pub"));
    }

    // One query text can contain several secrets (here three, of both kinds); every one of them must go.
    @Test
    void severalSecretsInOneText_areAllRedacted() {
        String result = redact("ALTER ROLE a PASSWORD 'one'; ALTER ROLE b ENCRYPTED PASSWORD 'two'; "
                + "ALTER SUBSCRIPTION s CONNECTION 'host=h password=three'");

        assertEquals("ALTER ROLE a PASSWORD '<redacted>'; ALTER ROLE b ENCRYPTED PASSWORD '<redacted>'; "
                + "ALTER SUBSCRIPTION s CONNECTION 'host=h password=<redacted>'", result);
    }

    // pg_stat_statements replaces values in normal DML with $1, so it holds no secret; a query that merely mentions
    // a password column must stay exactly as it is, or the UI would show SQL that was never run. The conninfo rule
    // only looks inside string literals; otherwise "password=$1" would be mangled.
    @ParameterizedTest
    @ValueSource(strings = {
            "SELECT id FROM users WHERE password = $1",
            "SELECT id FROM users WHERE password=$1",
            "UPDATE users SET password = $1 WHERE id = $2",
            "SELECT password, email FROM users",
            "ALTER ROLE app PASSWORD NULL"})
    void textWithoutSecret_isUnchanged(String query) {
        assertEquals(query, redact(query));
    }

    // pg_stat_statements can return a NULL text (unreadable query file); nothing to redact, and it must not throw.
    @Test
    void nullAndEmpty_areReturnedAsIs() {
        assertNull(redact(null));
        assertEquals("", redact(""));
    }

    // KNOWN GAP (documented): a dollar-quoted password is not redacted. This test pins today's behaviour so the
    // gap is visible; if it is closed, change this test. A SCRAM or md5 verifier in that form is still stopped by
    // the database CHECK, which fails the poll instead of storing it.
    @Test
    void dollarQuotedPassword_isKnownGap_notRedacted() {
        String query = "ALTER ROLE app PASSWORD $$hunter2$$";

        assertEquals(query, redact(query));
    }

    // The Java check mirrors the database CHECK in 003, so --read-once can predict what the DB would reject.
    @Test
    void containsPasswordHash_matchesTheVerifierFormatsOnly() {
        assertTrue(SecretRedactor.containsPasswordHash("x '" + FAKE_SCRAM + "'"));
        assertTrue(SecretRedactor.containsPasswordHash("x '" + FAKE_MD5 + "'"));
        assertFalse(SecretRedactor.containsPasswordHash("SELECT md5(email) FROM users"));
        assertFalse(SecretRedactor.containsPasswordHash("SET password_encryption = 'scram-sha-256'"));
        assertFalse(SecretRedactor.containsPasswordHash(null));
    }
}
