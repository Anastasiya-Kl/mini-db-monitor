import { REFRESH_SECONDS } from './autoRefresh.ts';
import type { CollectorStatus } from './types';

/** The collector's default POLL_INTERVAL_SECONDS, assumed when the status has no interval (polls before 006). */
export const DEFAULT_POLL_INTERVAL_SECONDS = 15;
/** "Down" never triggers sooner than this, however short the poll interval. */
const MIN_STALE_AFTER_SECONDS = 60;

/** No poll for longer than this means the collector is down: three missed polls, at least 60 s. */
export function staleAfterSeconds(pollIntervalSeconds: number | null): number {
  return Math.max(MIN_STALE_AFTER_SECONDS, 3 * (pollIntervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS));
}

/**
 * A status answer is evidence only while it is recent (the page asks every REFRESH_SECONDS; this allows two missed
 * answers). An older one means the page stopped asking (hidden tab) or can't get through: no evidence.
 */
export const STATUS_FRESH_SECONDS = 3 * REFRESH_SECONDS;

export type CollectorHealth =
  | { kind: 'unknown' } // no status answer yet
  | { kind: 'outdated'; answerAgeSeconds: number } // we have an answer, but it is too old to judge from
  | { kind: 'never' } // the collector has never polled
  | {
      kind: 'down' | 'ok';
      ageSeconds: number;
      lastPollAt: string;
      baselineOnly: boolean;
      /** The collector's poll interval (DEFAULT_POLL_INTERVAL_SECONDS when the status doesn't say). */
      pollIntervalSeconds: number;
    };

/**
 * Health from the status row. Age = the DB's seconds_since_last_poll + the time since that answer (monotonic
 * performance.now(), so the browser clock plays no part). An answer older than STATUS_FRESH_SECONDS is "outdated".
 */
export function collectorHealth(row: CollectorStatus | undefined, elapsedSinceLoadSeconds: number): CollectorHealth {
  if (row === undefined) {
    return { kind: 'unknown' };
  }
  if (elapsedSinceLoadSeconds > STATUS_FRESH_SECONDS) {
    return { kind: 'outdated', answerAgeSeconds: elapsedSinceLoadSeconds };
  }
  if (row.last_poll_at === null || row.seconds_since_last_poll === null) {
    return { kind: 'never' };
  }
  const ageSeconds = row.seconds_since_last_poll + elapsedSinceLoadSeconds;
  return {
    kind: ageSeconds > staleAfterSeconds(row.poll_interval_seconds) ? 'down' : 'ok',
    ageSeconds,
    lastPollAt: row.last_poll_at,
    baselineOnly: row.last_poll_was_baseline === true,
    pollIntervalSeconds: row.poll_interval_seconds ?? DEFAULT_POLL_INTERVAL_SECONDS,
  };
}

/** "Now" on the database clock, in epoch ms: the last poll's time plus its age. undefined before the first poll. */
export function dbNowMs(row: CollectorStatus | undefined, elapsedSinceLoadSeconds: number): number | undefined {
  if (row === undefined || row.last_poll_at === null || row.seconds_since_last_poll === null) {
    return undefined;
  }
  return Date.parse(row.last_poll_at) + (row.seconds_since_last_poll + elapsedSinceLoadSeconds) * 1000;
}

export const APP_TITLE = 'Mini DB Monitor';

/** The browser tab's title: a problem comes first, so it is visible while the page is in the background. */
export function statusTitle(health: CollectorHealth): string {
  switch (health.kind) {
    case 'down':
      return `● Down · ${APP_TITLE}`;
    case 'never':
      return `○ Never polled · ${APP_TITLE}`;
    case 'ok':
    case 'unknown':
    case 'outdated':
      return APP_TITLE;
  }
}

/**
 * Seconds since an AsyncState's loadedAt (performance.now() based); 0 if it never loaded. `now` is the shared
 * clock's value (useNow), so every place on the screen computes the same age; never negative (an answer can land
 * between two ticks of that clock).
 */
export function secondsSince(loadedAt: number | undefined, now: number = performance.now()): number {
  return loadedAt === undefined ? 0 : Math.max(0, (now - loadedAt) / 1000);
}
