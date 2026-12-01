// Row types of the views (004, 006) and the top_queries function (005), column for column. PostgREST sends bigint
// and double precision as JSON numbers and timestamptz as ISO-8601 strings with an offset. queryid is text on
// purpose (64-bit values lose precision as JavaScript numbers); the UI identifies a statement by statement_id.
//
// `type`, not `interface`: supabase-js needs rows assignable to Record<string, unknown>, which interfaces are not.

import type { TopQueriesWindow } from './timeWindow';

/** A row of monitoring.top_queries(p_minutes): one row per statement, intervals fully inside the window. */
export type TopQuery = {
  statement_id: number;
  queryid: string;
  rolname: string;
  query: string;
  calls: number;
  total_exec_time_ms: number;
  mean_exec_time_ms: number; // sum(total) / sum(calls): weighted by calls
  share_of_db_time_pct: number | null; // null only if the window's total time is 0
  last_seen: string;
};

/** monitoring.statement_intervals_1h: the intervals of one statement that ended in the last hour. */
export type StatementInterval = {
  statement_id: number;
  interval_start: string;
  interval_end: string;
  duration_seconds: number;
  calls: number;
  total_exec_time_ms: number;
  mean_exec_time_ms: number;
};

/** monitoring.poll_times_1h: every poll of the last hour (a poll without an interval row means 0 calls). */
export type PollTime = {
  polled_at: string;
  is_baseline: boolean;
  global_reset: boolean;
};

/** monitoring.collector_status: always exactly one row; every column is null before the first poll. */
export type CollectorStatus = {
  last_poll_at: string | null;
  seconds_since_last_poll: number | null; // computed by the DB clock, so the browser clock doesn't matter
  last_poll_was_baseline: boolean | null;
  last_poll_intervals: number | null;
  stats_reset: string | null;
  last_global_reset_at: string | null;
  poll_interval_seconds: number | null; // the latest poll's POLL_INTERVAL_SECONDS (006); null for older polls
};

type View<Row> = { Row: Row; Relationships: [] };

/** The monitoring schema as the UI uses it: three views and one function. The base tables are not readable. */
export type Database = {
  monitoring: {
    Tables: Record<never, never>;
    Views: {
      statement_intervals_1h: View<StatementInterval>;
      poll_times_1h: View<PollTime>;
      collector_status: View<CollectorStatus>;
    };
    Functions: {
      top_queries: { Args: { p_minutes: TopQueriesWindow }; Returns: TopQuery[] };
    };
  };
};
