import { useSyncExternalStore } from 'react';
import { type CollectorHealth, collectorHealth, dbNowMs, secondsSince } from './health';
import type { CollectorStatus } from './types';
import type { AsyncResult } from './useAsync';

/**
 * One clock for the whole page: a single 1 s timer, and every subscriber re-renders on the same tick with the same
 * performance.now() value, so every "x s ago" on screen agrees.
 */
const TICK_MS = 1000;

let now = performance.now();
let timer: number | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    now = performance.now();
    timer = window.setInterval(() => {
      now = performance.now();
      for (const notify of listeners) {
        notify();
      }
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };
}

function getNow(): number {
  return now;
}

/** performance.now() of the shared clock's last tick; re-renders the caller every second. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, getNow);
}

/**
 * The single source of truth for "how is the collector" and "what time is it on the DB": the pill, the banner and
 * the table's empty state all call this, so they show the same "last poll x s ago" on the same tick.
 */
export function useCollectorHealth(status: AsyncResult<CollectorStatus>): {
  health: CollectorHealth;
  dbNow: number | undefined;
} {
  const elapsed = secondsSince(status.loadedAt, useNow());
  return { health: collectorHealth(status.data, elapsed), dbNow: dbNowMs(status.data, elapsed) };
}
