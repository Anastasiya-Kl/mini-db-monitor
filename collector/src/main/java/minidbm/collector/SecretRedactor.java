package minidbm.collector;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Removes passwords from pg_stat_statements query texts before anything is stored.
 *
 * <p>pg_stat_statements replaces the values in normal DML with $1, but utility statements (ALTER ROLE, CREATE
 * SUBSCRIPTION, ...) keep their literals, so a text like {@code ALTER USER x PASSWORD '<verifier>'} is stored as is.
 *
 * <p>Two rules, both case-insensitive:
 * <ol>
 *   <li>{@code PASSWORD '...'} or {@code PASSWORD E'...'}: the literal becomes {@code '<redacted>'}.</li>
 *   <li>Inside any string literal: conninfo {@code password=...} and URI {@code scheme://user:...@} passwords.
 *       Only inside literals, so DML like {@code WHERE password=$1} is never touched.</li>
 * </ol>
 *
 * <p>Known gaps (documented): dollar-quoted passwords ({@code PASSWORD $$...$$}); secrets in DO or function
 * bodies, ALTER ... SET, or comments. Literals are found with a regex, not a SQL parser, so a quote inside a
 * double-quoted identifier or a comment can shift literal boundaries. The database CHECK in
 * db/003_secret_protection.sql is the backstop for SCRAM and md5 verifiers.
 */
public final class SecretRedactor {

    static final String REDACTED = "<redacted>";

    // '...' where a quote inside is written as ''.
    private static final String PLAIN_LITERAL = "'(?:[^']|'')*'";
    // E'...' where a quote can also be written as \' (a backslash escapes any character).
    // The lookbehind stops the E of a word such as LIKE'x' from being read as an E prefix.
    private static final String ESCAPE_LITERAL = "(?<![\\w$])[Ee]'(?:[^'\\\\]|''|\\\\.)*'";
    private static final String ANY_LITERAL = ESCAPE_LITERAL + "|" + PLAIN_LITERAL;

    // Rule 1. Group 1 keeps the keyword and the whitespace as written.
    private static final Pattern PASSWORD_LITERAL =
            Pattern.compile("(?is)(\\bpassword\\s+)(?:" + ANY_LITERAL + ")");

    // Rule 2: the literals to look inside, and the two password shapes found in connection strings.
    private static final Pattern LITERAL = Pattern.compile("(?s)" + ANY_LITERAL);
    // conninfo: password=value, or password='quoted value' (the quotes are doubled inside the SQL literal).
    private static final Pattern CONNINFO_PASSWORD =
            Pattern.compile("(?is)(\\bpassword\\s*=\\s*)(?:''.*?''|[^\\s']+)");
    // URI: scheme://user:password@host. No '/' allowed in the password part, so host:port/db never matches.
    private static final Pattern URI_PASSWORD = Pattern.compile("(://[^:/@\\s']*:)[^@/\\s']+@");

    // The formats the database CHECK rejects: a SCRAM verifier and a legacy md5 hash ('md5' + 32 hex digits).
    private static final Pattern PASSWORD_HASH = Pattern.compile("SCRAM-SHA-256\\$|md5[0-9a-f]{32}");

    private SecretRedactor() {
    }

    /** Returns the text with passwords replaced by {@value #REDACTED}. null and "" are returned unchanged. */
    public static String redact(String query) {
        if (query == null || query.isEmpty()) {
            return query;
        }
        String result = PASSWORD_LITERAL.matcher(query).replaceAll("$1'" + REDACTED + "'");
        return redactInsideLiterals(result);
    }

    /** True if the text still holds what the database CHECK would reject. Mirrors db/003_secret_protection.sql. */
    public static boolean containsPasswordHash(String text) {
        return text != null && PASSWORD_HASH.matcher(text).find();
    }

    private static String redactInsideLiterals(String text) {
        Matcher literal = LITERAL.matcher(text);
        StringBuilder out = new StringBuilder(text.length());
        while (literal.find()) {
            String redacted = CONNINFO_PASSWORD.matcher(literal.group()).replaceAll("$1" + REDACTED);
            redacted = URI_PASSWORD.matcher(redacted).replaceAll("$1" + REDACTED + "@");
            literal.appendReplacement(out, Matcher.quoteReplacement(redacted));
        }
        literal.appendTail(out);
        return out.toString();
    }
}
