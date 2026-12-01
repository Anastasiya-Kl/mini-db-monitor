import { useReducer } from 'react';
import { fetchCollectorStatus } from './api';
import { REFRESH_SECONDS } from './autoRefresh';
import type { MonitoringClient } from './supabase';
import type { CollectorStatus } from './types';
import { type AsyncResult, useAsync } from './useAsync';
import { useAutoRefresh } from './useAutoRefresh';

/**
 * Loads collector_status on start and on every refreshSignal (auto-refresh tick or Refresh button). While the
 * data's auto-refresh is off it keeps checking itself every REFRESH_SECONDS anyway: a frozen "running", or a "down"
 * banner that is only stale, would be worse than one tiny request. Called once in App: the banner and the table's
 * empty state read the same answer.
 */
export function useCollectorStatus(
  client: MonitoringClient,
  refreshSignal: number,
  selfCheck: boolean,
): AsyncResult<CollectorStatus> {
  const [ownSignal, bumpOwnSignal] = useReducer((count: number) => count + 1, 0);
  useAutoRefresh(selfCheck, REFRESH_SECONDS * 1000, bumpOwnSignal);
  return useAsync(() => fetchCollectorStatus(client), [client], { refreshSignal: refreshSignal + ownSignal });
}
