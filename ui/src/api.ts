import type { PostgrestError } from '@supabase/supabase-js';
import type { MonitoringClient } from './supabase';
import type { TopQueriesWindow } from './timeWindow';
import type { CollectorStatus, PollTime, StatementInterval, TopQuery } from './types';

/** The table shows at most this many statements; one more is fetched to know whether the list was cut. */
export const TOP_QUERIES_LIMIT = 50;

/**
 * Every request gives up after this. Without a timeout a hung request would keep its spinner or skeleton forever,
 * and useAsync skips refreshes while a request is in flight, so that area would never refresh again.
 */
const REQUEST_TIMEOUT_MS = 10_000;

function timeout(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

/** Columns the top-queries table can sort by. Sorting happens in the database, BEFORE the limit. */
export type TopQuerySortColumn = 'total_exec_time_ms' | 'mean_exec_time_ms' | 'calls';

export type TopQuerySort = { column: TopQuerySortColumn; ascending: boolean };

/** An API error with a hint for the usual setup mistakes, shown as is in the error state. */
export class ApiError extends Error {
  readonly code: string;
  readonly hint: string | undefined;

  constructor(error: PostgrestError) {
    super(error.message);
    this.name = 'ApiError';
    this.code = error.code;
    this.hint = hintFor(error);
  }
}

function hintFor(error: PostgrestError): string | undefined {
  switch (error.code) {
    case 'PGRST106':
      return 'The monitoring schema is not exposed: add it under Data API settings > Exposed schemas.';
    case 'PGRST205':
      return 'The view was not found: run db/004_views.sql and db/006_poll_interval.sql (they reload the API cache).';
    case 'PGRST202':
      return 'The function top_queries was not found: run db/005_top_queries_function.sql.';
    case '42501':
      return 'Permission denied: db/004 and db/006 grant SELECT on the views, db/005 EXECUTE on top_queries.';
    default:
      // A timeout or failed fetch has no hint: describeError (errors.ts) gives it its "Network error" line.
      return error.hint || undefined;
  }
}

function orThrow<T>(result: { data: T | null; error: PostgrestError | null }): T {
  if (result.error) {
    throw new ApiError(result.error);
  }
  if (result.data === null) {
    throw new Error('The API returned no data.');
  }
  return result.data;
}

/**
 * Top queries of the chosen window, through the monitoring.top_queries function (one code path for 5, 15 and 60).
 * Sorted and limited server-side: sorting the first 50 rows in the browser would show the wrong top 50.
 * statement_id is a tie-breaker, so equal values keep a stable order on refresh. Returns up to LIMIT + 1 rows
 * (cutAtLimit in topQueries.ts keeps LIMIT and records whether there were more).
 * select('*') on purpose: for an RPC, PostgREST orders over the SELECTED columns only (error 42703 otherwise), so
 * a narrower select would have to include every sort column.
 */
export async function fetchTopQueries(
  client: MonitoringClient,
  sort: TopQuerySort,
  windowMinutes: TopQueriesWindow,
): Promise<TopQuery[]> {
  return orThrow(
    await client
      .rpc('top_queries', { p_minutes: windowMinutes })
      .select('*')
      .order(sort.column, { ascending: sort.ascending, nullsFirst: false })
      .order('statement_id', { ascending: true })
      .limit(TOP_QUERIES_LIMIT + 1)
      .abortSignal(timeout()),
  );
}

/** The intervals of one statement in the last hour, oldest first (≤ 240 rows at a 15 s poll interval). */
export async function fetchStatementIntervals(
  client: MonitoringClient,
  statementId: number,
): Promise<StatementInterval[]> {
  return orThrow(
    await client
      .from('statement_intervals_1h')
      .select('*')
      .eq('statement_id', statementId)
      .order('interval_end', { ascending: true })
      .abortSignal(timeout()),
  );
}

/** Every poll of the last hour, oldest first: the chart's time grid for filling zero-call gaps. */
export async function fetchPollTimes(client: MonitoringClient): Promise<PollTime[]> {
  return orThrow(
    await client.from('poll_times_1h').select('*').order('polled_at', { ascending: true }).abortSignal(timeout()),
  );
}

/** The collector's health. The view always returns exactly one row, so .single() is safe. */
export async function fetchCollectorStatus(client: MonitoringClient): Promise<CollectorStatus> {
  return orThrow(await client.from('collector_status').select('*').abortSignal(timeout()).single());
}
