// Pure helpers for the top-queries table (unit-tested in topQueries.test.ts). `.ts` on the value import so Node's
// test runner can load this file directly (like chartData.ts).
import type { TopQuerySort, TopQuerySortColumn } from './api';
import { formatCount, formatDuration, formatPercent } from './format.ts';
import type { TopQueriesWindow } from './timeWindow';
import type { TopQuery } from './types';

/** Worst first: the query that used the most database time. */
export const DEFAULT_SORT: TopQuerySort = { column: 'total_exec_time_ms', ascending: false };

/** Newlines, tabs and runs of spaces become one space, so a statement fits on one table row. */
export function oneLineSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/** Clicking the sorted column flips its direction; another column starts biggest first. */
export function nextSort(current: TopQuerySort, column: TopQuerySortColumn): TopQuerySort {
  return current.column === column ? { column, ascending: !current.ascending } : { column, ascending: false };
}

/** aria-sort for a header: only the sorted column gets one. */
export function ariaSortFor(sort: TopQuerySort, column: TopQuerySortColumn): 'ascending' | 'descending' | undefined {
  if (sort.column !== column) {
    return undefined;
  }
  return sort.ascending ? 'ascending' : 'descending';
}

/** The rows on screen (at most the limit), whether the database had more, and the sort they were loaded with. */
export type TopQueriesData = { rows: TopQuery[]; truncated: boolean; sort: TopQuerySort };

/** The API fetches limit + 1 rows: keep `limit`; one more means the list was cut. */
export function cutAtLimit(fetched: readonly TopQuery[], limit: number): { rows: TopQuery[]; truncated: boolean } {
  return { rows: fetched.slice(0, limit), truncated: fetched.length > limit };
}

export function sameSort(a: TopQuerySort, b: TopQuerySort): boolean {
  return a.column === b.column && a.ascending === b.ascending;
}

/**
 * The arrow the headers show: the requested sort at once while it loads (old rows dimmed: `resorting`), else the
 * sort the rows on screen really have, so after a failed re-sort it never claims an order the rows don't have.
 */
export function sortView(
  requested: TopQuerySort,
  loaded: TopQuerySort | undefined,
  loading: boolean,
): { shown: TopQuerySort; resorting: boolean } {
  if (loaded === undefined || sameSort(requested, loaded)) {
    return { shown: requested, resorting: false };
  }
  return loading ? { shown: requested, resorting: true } : { shown: loaded, resorting: false };
}

/** What the user clicked, and the window its numbers were measured in. */
export type SelectedQuery = { row: TopQuery; windowMinutes: TopQueriesWindow };

/** windowMinutes: the window the row's numbers belong to (null when nothing is selected). */
export type Selection = { row: TopQuery | null; inTopList: boolean; windowMinutes: TopQueriesWindow | null };

/**
 * The selected statement, matched by statement_id: the fresh row of the current window if it is in the list,
 * otherwise the row as it was when selected, with the window it was measured in (inTopList = false, so the table
 * can say it left the list). With no rows loaded yet there is nothing to say, so inTopList is true.
 */
export function resolveSelection(
  rows: readonly TopQuery[] | undefined,
  selected: SelectedQuery | null,
  currentWindow: TopQueriesWindow,
): Selection {
  if (selected === null) {
    return { row: null, inTopList: false, windowMinutes: null };
  }
  if (rows === undefined) {
    return { row: selected.row, inTopList: true, windowMinutes: selected.windowMinutes };
  }
  const fresh = rows.find((row) => row.statement_id === selected.row.statement_id);
  return fresh
    ? { row: fresh, inTopList: true, windowMinutes: currentWindow }
    : { row: selected.row, inTopList: false, windowMinutes: selected.windowMinutes };
}

/**
 * Width of the share bar in %, scaled to the largest share in the list so the top row's bar is full width (the
 * label next to it shows the real %). Kept inside 0..100; missing values draw no bar.
 */
export function shareBarPercent(share: number | null, maxShare: number | null): number {
  if (share === null || maxShare === null || !Number.isFinite(share) || !Number.isFinite(maxShare) || maxShare <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (share / maxShare) * 100));
}

export type StatementKind = 'query' | 'session' | 'ddl';

// Transaction control and session settings: real but rarely the culprit, so the table mutes them.
const SESSION_KEYWORDS = new Set([
  'BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE',
  'SET', 'RESET', 'DISCARD', 'SHOW', 'LISTEN', 'NOTIFY',
]);
// Schema changes and maintenance: tagged but NOT muted, because a DROP INDEX can be the cause of a regression.
// DO is deliberately absent: an anonymous code block can contain anything, so it stays an untagged 'query'.
const DDL_KEYWORDS = new Set([
  'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'COMMENT', 'GRANT', 'REVOKE',
  'VACUUM', 'ANALYZE', 'ANALYSE', 'REINDEX',
]);

/** 'session' | 'ddl' | 'query', from the first keyword after leading whitespace and comments. */
export function statementKind(sql: string): StatementKind {
  const withoutLeadingComments = sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '');
  const keyword = /^[A-Za-z]+/.exec(withoutLeadingComments)?.[0].toUpperCase() ?? '';
  if (SESSION_KEYWORDS.has(keyword)) {
    return 'session';
  }
  if (DDL_KEYWORDS.has(keyword)) {
    return 'ddl';
  }
  return 'query';
}

export type LatencySeverity = 'normal' | 'very-slow';

/** One threshold: a mean of 1 s or more is "very slow" (a lower one would flag one-off migrations as noise). */
export const VERY_SLOW_MS = 1000;

export function latencySeverity(meanMs: number): LatencySeverity {
  return meanMs >= VERY_SLOW_MS ? 'very-slow' : 'normal';
}

/**
 * One KPI tile above the table: label, big value, and an optional small line under it: a text hint, or `sql`
 * (the statement the tile is about, shown as one line of monospace).
 */
export type SummaryTile = { label: string; value: string; hint: string | null; sql: string | null };

/** "12 statements", "1 statement", or "50+ statements" when the list was cut. */
export function statementsLabel(rows: readonly TopQuery[], truncated: boolean, locale?: string): string {
  if (truncated) {
    return `${formatCount(rows.length, locale)}+ statements`;
  }
  return `${formatCount(rows.length, locale)} ${rows.length === 1 ? 'statement' : 'statements'}`;
}

/**
 * The KPI tiles: Total DB time, Calls, and the statement with the largest share (named, since it isn't row 01 under
 * every sort). A cut list keeps the DB time exact (see summarize) and says "50+" and "in the top 50".
 */
export function summaryTiles(rows: readonly TopQuery[], truncated: boolean, locale?: string): SummaryTile[] {
  if (rows.length === 0) {
    return [
      { label: 'Total DB time', value: NO_VALUE, hint: null, sql: null },
      { label: 'Calls', value: NO_VALUE, hint: null, sql: null },
      { label: 'Top statement', value: NO_VALUE, hint: null, sql: null },
    ];
  }
  const summary = summarize(rows, truncated);
  const top = rows.find((row) => row.share_of_db_time_pct === summary.topShare);
  return [
    {
      label: 'Total DB time',
      value: formatDuration(summary.dbTimeMs, locale),
      hint: `across ${statementsLabel(rows, truncated, locale)}`,
      sql: null,
    },
    {
      label: 'Calls',
      value: formatCount(summary.calls, locale),
      hint: truncated ? `in the top ${formatCount(rows.length, locale)}` : null,
      sql: null,
    },
    {
      label: 'Top statement',
      value: summary.topShare === null ? NO_VALUE : `${formatPercent(summary.topShare, locale)} of DB time`,
      hint: null,
      sql: top?.query ?? null,
    },
  ];
}

/** The en dash the formatters use for "no value". */
const NO_VALUE = '–';

export type Summary = {
  /** DB time of ALL visible statements in the window (exact even when the list is cut). */
  dbTimeMs: number;
  /** Calls of the loaded rows (only the top `limit` when truncated). */
  calls: number;
  /** The largest share among the loaded rows. */
  topShare: number | null;
  statements: number;
  /** The database had more rows than the limit, so calls and statements cover only the loaded rows. */
  truncated: boolean;
};

/**
 * Numbers for the summary tiles, from the loaded rows only (no extra query). When the list is cut at the limit,
 * the total DB time is still exact: every row's share is computed by the database over ALL visible statements, so
 * total = (a row's total) / (its share) × 100. The largest row is used, for the smallest rounding error.
 */
export function summarize(rows: readonly TopQuery[], truncated: boolean): Summary {
  const calls = rows.reduce((sum, row) => sum + row.calls, 0);
  const shares = rows.map((row) => row.share_of_db_time_pct).filter((share): share is number => share !== null);
  const topShare = shares.length > 0 ? Math.max(...shares) : null;
  const plainTotal = rows.reduce((sum, row) => sum + row.total_exec_time_ms, 0);
  const largest = rows.find((row) => row.share_of_db_time_pct === topShare);
  const dbTimeMs =
    truncated && largest !== undefined && topShare !== null && topShare > 0
      ? (largest.total_exec_time_ms / topShare) * 100
      : plainTotal;
  return { dbTimeMs, calls, topShare, statements: rows.length, truncated };
}
