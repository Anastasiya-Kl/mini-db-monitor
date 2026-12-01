// How an error is shown: a human first line when we know what it means, and the raw text below it. Pure and
// unit-tested (errors.test.ts).

export type ErrorDescription = {
  /** A human line ("Network error: can't reach Supabase"); null when the raw text is the best we have. */
  title: string | null;
  /** The raw error text (with the PostgREST code, if any), shown in small monospace. */
  detail: string;
};

export const NETWORK_ERROR_TITLE = "Network error: can't reach Supabase";

/**
 * The request never got an HTTP answer. postgrest-js reports a failed fetch as "<name>: <message>": the browser's
 * TypeError ("Failed to fetch" in Chrome, "Load failed" in Safari, "NetworkError when attempting to fetch
 * resource." in Firefox), our 10 s AbortSignal.timeout (TimeoutError), or an abort (AbortError).
 */
const NETWORK_PREFIXES = ['TypeError:', 'TimeoutError:', 'AbortError:', 'FetchError:'];

export function describeError(error: { message: string; code?: string }): ErrorDescription {
  const detail = error.code ? `${error.message} (code ${error.code})` : error.message;
  const network = NETWORK_PREFIXES.some((prefix) => error.message.startsWith(prefix));
  return { title: network ? NETWORK_ERROR_TITLE : null, detail };
}
