// The top-queries window (5, 15 or 60 minutes) and its place in the URL (?window=15). Pure, unit-tested.

/** The only windows monitoring.top_queries accepts (its parameter is a domain with CHECK IN (5, 15, 60)). */
export const WINDOWS = [5, 15, 60] as const;
export type TopQueriesWindow = (typeof WINDOWS)[number];
export const DEFAULT_WINDOW: TopQueriesWindow = 15;

/** The window from a URL search string. Only exactly "5", "15" or "60" count; anything else is the default. */
export function parseWindow(search: string): TopQueriesWindow {
  const raw = new URLSearchParams(search).get('window');
  return WINDOWS.find((minutes) => String(minutes) === raw) ?? DEFAULT_WINDOW;
}

/** The search string with ?window= set to `minutes`, keeping every other parameter (for history.replaceState). */
export function withWindow(search: string, minutes: TopQueriesWindow): string {
  const params = new URLSearchParams(search);
  params.set('window', String(minutes));
  return `?${params.toString()}`;
}

/** "last 15 minutes": the wording of titles and empty states. */
export function windowLabel(minutes: TopQueriesWindow): string {
  return `last ${minutes} minutes`;
}
