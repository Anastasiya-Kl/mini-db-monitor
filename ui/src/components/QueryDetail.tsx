import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { fetchPollTimes, fetchStatementIntervals } from '../api';
import {
  CHART_HEIGHT_PX,
  chartDomain,
  chartSummary,
  fillGaps,
  hasCalls,
  plotPoints,
  resetTimes,
  typicalIntervalSeconds,
} from '../chartData';
import { formatCount, formatDuration, formatPercent } from '../format';
import type { MonitoringClient } from '../supabase';
import { type TopQueriesWindow, windowLabel } from '../timeWindow';
import type { TopQuery } from '../types';
import { useAsync } from '../useAsync';
import { ErrorState } from './ErrorState';
import { MeanTime } from './MeanTime';
import { SoftNote } from './SoftNote';
import { StatTile } from './StatTile';

// Recharts is most of the bundle and only needed once a query is selected: load it then, so the status and the
// table appear sooner (Vite puts it in its own chunk).
const QueryChart = lazy(() => import('./QueryChart').then((module) => ({ default: module.QueryChart })));

type Props = {
  client: MonitoringClient;
  /** The selected statement. App renders this component with key={statement_id}, so a different statement
   *  starts with empty data instead of showing the previous one's chart under the new title. */
  row: TopQuery;
  /** false: the statement left the top list, so `row` holds the numbers from when it was selected. */
  inTopList: boolean;
  /** The window `row`'s numbers were measured in (the current one, or the one it was selected in). */
  windowMinutes: TopQueriesWindow;
  /** Auto-refresh tick or Refresh button: reload unless a request for this chart is still running. */
  refreshSignal: number;
  /** "Now" on the DB clock (epoch ms), for the chart's one-hour window; undefined before the first poll. */
  dbNow: number | undefined;
};

export function QueryDetail({ client, row, inTopList, windowMinutes, refreshSignal, dbNow }: Props) {
  const statementId = row.statement_id;
  // Both requests together; a refresh of the same statement keeps the previous chart visible while loading.
  const series = useAsync(
    async () => {
      const [intervals, polls] = await Promise.all([
        fetchStatementIntervals(client, statementId),
        fetchPollTimes(client),
      ]);
      const filled = fillGaps(intervals, polls);
      return {
        points: plotPoints(filled),
        intervalSeconds: typicalIntervalSeconds(filled),
        resets: resetTimes(polls),
      };
    },
    [client, statementId],
    { refreshSignal },
  );
  const points = series.data?.points ?? [];
  const domain = chartDomain(dbNow, points);
  const intervalSeconds = series.data?.intervalSeconds ?? null;

  return (
    <div className="detail">
      {/* The identity is the SQL box's footer line; queryid is monospace and may wrap, so it can't overflow. */}
      <SqlBlock
        sql={row.query}
        footer={
          <>
            {row.rolname} · queryid <code>{row.queryid}</code>
          </>
        }
      />

      <dl className="tiles detail-tiles">
        <StatTile label={`Calls (${windowMinutes} min)`} value={formatCount(row.calls)} />
        <StatTile label={`Total time (${windowMinutes} min)`} value={formatDuration(row.total_exec_time_ms)} />
        <StatTile label={`Mean time (${windowMinutes} min)`} value={<MeanTime ms={row.mean_exec_time_ms} big />} />
        <StatTile label={`Share of DB time (${windowMinutes} min)`} value={formatPercent(row.share_of_db_time_pct)} />
      </dl>
      {!inTopList ? (
        <p className="note">
          These numbers are from when you selected the query ({windowLabel(windowMinutes)}); it is not in the current
          top list.
        </p>
      ) : null}

      <div className="chart-section">
        <div className="chart-heading">
          <div className="chart-title">
            <h3>Calls and mean latency</h3>
            {/* The measured median interval (poll interval + poll duration, hence ≈), once the series has loaded. */}
            <span className="chart-subtitle">
              {' '}
              · last hour, per poll interval{intervalSeconds === null ? '' : ` (≈${intervalSeconds} s)`}
            </span>
            {/* A refresh of this chart in flight (the first load shows the skeleton instead); not announced. */}
            {series.loading && series.data !== undefined ? (
              <span className="spinner spinner-inline" aria-hidden="true" />
            ) : null}
          </div>
          {/* HTML legend; hidden from screen readers, which get the chart's text summary instead. */}
          <ul className="chart-legend" aria-hidden="true">
            <li>
              <span className="legend-line" /> Mean latency
            </li>
            <li>
              <span className="legend-bar" /> Calls
            </li>
          </ul>
        </div>

        {/* The chart's height is reserved in every state, so the page doesn't grow after the scroll on selection. */}
        <div className="chart-area" style={{ minHeight: CHART_HEIGHT_PX }}>
          {series.data === undefined ? (
            series.error ? (
              <ErrorState
                title="Couldn't load the last hour for this query"
                error={series.error}
                onRetry={series.reload}
              />
            ) : (
              <ChartSkeleton />
            )
          ) : (
            <>
              {series.error ? (
                <ErrorState
                  title="Couldn't refresh the chart; it shows the last successful load"
                  error={series.error}
                  onRetry={series.reload}
                />
              ) : null}
              {hasCalls(points) && domain !== undefined ? (
                // The chart code is loaded on the first selection: the same skeleton covers that moment.
                <Suspense fallback={<ChartSkeleton />}>
                  <QueryChart
                    points={points}
                    resets={series.data.resets}
                    domain={domain}
                    summary={chartSummary(points)}
                    intervalSeconds={intervalSeconds}
                  />
                </Suspense>
              ) : (
                <div role="status">
                  <SoftNote>No calls in the last hour for this query.</SoftNote>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The chart's placeholder: one block with the chart's exact height. Screen readers hear "Loading…" instead. */
function ChartSkeleton() {
  return (
    <>
      <p className="visually-hidden" role="status">
        Loading the last hour…
      </p>
      <div className="skeleton skeleton-block" style={{ height: CHART_HEIGHT_PX }} aria-hidden="true" />
    </>
  );
}

/** The full SQL, wrapped, with a Copy button and short "Copied" feedback, and a small muted footer line. */
function SqlBlock({ sql, footer }: { sql: string; footer: ReactNode }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (copyState === 'idle') {
      return undefined;
    }
    const id = setTimeout(() => setCopyState('idle'), 2000);
    return () => clearTimeout(id);
  }, [copyState]);

  function copy() {
    // The Clipboard API only exists in secure contexts (https or localhost).
    if (!('clipboard' in navigator)) {
      setCopyState('failed');
      return;
    }
    navigator.clipboard.writeText(sql).then(
      () => setCopyState('copied'),
      () => setCopyState('failed'),
    );
  }

  return (
    <div className="sql-block">
      <pre className="sql-full">
        <code>{sql}</code>
      </pre>
      <p className="sql-meta">{footer}</p>
      {/* Top-right corner of the SQL box; the "Copied" feedback is a live region, so screen readers hear it. */}
      <div className="sql-actions">
        <span className="muted small" role="status">
          {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? "Couldn't copy (no clipboard access)" : ''}
        </span>
        <button type="button" className="icon-button" aria-label="Copy SQL" title="Copy SQL" onClick={copy}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
            <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M3.5 10.5h-.5A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h5A1.5 1.5 0 0 1 9.5 3v.5" fill="none"
              stroke="currentColor" strokeWidth="1.3" />
          </svg>
        </button>
      </div>
    </div>
  );
}
