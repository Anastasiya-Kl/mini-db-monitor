// Pure auto-refresh decisions (unit-tested in autoRefresh.test.ts; no React, so Node's test runner can load it).

/**
 * The page's one refresh cadence: the data's auto-refresh, the status self-check while it is paused, and (×3) how
 * long a status answer counts as fresh. It matches the collector's DEFAULT poll interval; with a longer
 * POLL_INTERVAL_SECONDS some refreshes find nothing new. Collector health uses the real interval (health.ts).
 */
export const REFRESH_SECONDS = 15;

/**
 * Refresh immediately when auto-refresh is switched ON (not 15 s later). Not on page load (the first load is
 * already running), not when switched off, and not while the tab is hidden (it refreshes when visible again).
 */
export function refreshOnEnable(wasEnabled: boolean, enabled: boolean, tabHidden: boolean): boolean {
  return !wasEnabled && enabled && !tabHidden;
}
