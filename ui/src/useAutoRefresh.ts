import { useEffect, useRef } from 'react';
import { refreshOnEnable } from './autoRefresh';

/**
 * Calls `onTick` every `intervalMs` while `enabled` and the tab is visible. A hidden tab makes no requests at all;
 * when it becomes visible again, `onTick` runs once at once (the data may be minutes old) and the timer restarts.
 * Switching `enabled` on also runs `onTick` at once.
 */
export function useAutoRefresh(enabled: boolean, intervalMs: number, onTick: () => void): void {
  // The latest callback, without restarting the timer whenever the caller re-renders.
  const tick = useRef(onTick);
  useEffect(() => {
    tick.current = onTick;
  });
  const wasEnabled = useRef(enabled);

  useEffect(() => {
    const refreshNow = refreshOnEnable(wasEnabled.current, enabled, document.hidden);
    wasEnabled.current = enabled;
    if (!enabled) {
      return undefined;
    }
    if (refreshNow) {
      tick.current();
    }
    let timer: number | undefined;
    const start = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => tick.current(), intervalMs);
      }
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else {
        tick.current();
        start();
      }
    };

    if (!document.hidden) {
      start();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs]);
}
