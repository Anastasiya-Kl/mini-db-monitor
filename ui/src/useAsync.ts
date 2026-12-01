import { type DependencyList, useCallback, useEffect, useRef, useState } from 'react';

export type AsyncState<T> = {
  /** The last successful result. Kept while reloading and after a failed reload, so the screen never blanks. */
  data: T | undefined;
  /** The last failure; cleared by the next success. */
  error: Error | undefined;
  loading: boolean;
  /** performance.now() of the last success: monotonic, so a changed system clock can't make "x s ago" jump. */
  loadedAt: number | undefined;
};

export type AsyncResult<T> = AsyncState<T> & { reload: () => void };

export type AsyncOptions = {
  /**
   * A counter. When it changes (auto-refresh tick, Refresh button), reload, but ONLY if no request of this area is
   * still running: a slow database must not pile up requests.
   */
  refreshSignal?: number;
  /**
   * When this value changes, the old data is dropped instead of kept while loading (e.g. the window: the numbers of
   * the last 15 minutes must never show under the title "last 5 minutes"). Must also be part of `deps`.
   */
  resetKey?: unknown;
};

const EMPTY: AsyncState<never> = { data: undefined, error: undefined, loading: true, loadedAt: undefined };

/**
 * Runs `load` when `deps` change (like useEffect), on reload(), and on a refreshSignal change. Only the newest
 * request may update the state: a slow old response can't overwrite a newer one, and nothing is set after unmount.
 */
export function useAsync<T>(load: () => Promise<T>, deps: DependencyList, options: AsyncOptions = {}): AsyncResult<T> {
  const { refreshSignal = 0, resetKey } = options;
  const [state, setState] = useState<AsyncState<T>>(EMPTY);
  const latestRequest = useRef(0);
  const inFlight = useRef(false);
  const lastResetKey = useRef(resetKey);
  const lastSignal = useRef(refreshSignal);

  // `load` is a new closure on every render; the caller's deps decide when it really changed.
  const reload = useCallback(() => {
    const request = ++latestRequest.current;
    inFlight.current = true;
    const reset = !Object.is(lastResetKey.current, resetKey);
    lastResetKey.current = resetKey;
    setState((previous) => (reset ? EMPTY : { ...previous, loading: true }));
    load().then(
      (data) => {
        if (request === latestRequest.current) {
          inFlight.current = false;
          setState({ data, error: undefined, loading: false, loadedAt: performance.now() });
        }
      },
      (error: unknown) => {
        if (request === latestRequest.current) {
          inFlight.current = false;
          setState((previous) => ({ ...previous, error: toError(error), loading: false }));
        }
      },
    );
  }, deps);

  useEffect(() => {
    reload();
    return () => {
      latestRequest.current += 1; // new deps or unmount: the request in flight is now stale
      inFlight.current = false;
    };
  }, [reload]);

  // Only a CHANGE of the signal triggers (not the first render, which the effect above already loads).
  useEffect(() => {
    if (lastSignal.current === refreshSignal) {
      return;
    }
    lastSignal.current = refreshSignal;
    if (!inFlight.current) {
      reload();
    }
  }, [refreshSignal, reload]);

  return { ...state, reload };
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
