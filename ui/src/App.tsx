import { useEffect, useReducer, useRef, useState } from 'react';
import { fetchTopQueries, TOP_QUERIES_LIMIT, type TopQuerySort } from './api';
import { REFRESH_SECONDS } from './autoRefresh';
import { CollectorStatus } from './components/CollectorStatus';
import { QueryDetail } from './components/QueryDetail';
import { RefreshControls } from './components/RefreshControls';
import { StatusPill } from './components/StatusPill';
import { TopQueriesTable } from './components/TopQueriesTable';
import { WindowSelector } from './components/WindowSelector';
import { dbNowMs, secondsSince } from './health';
import { needsScrollIntoView } from './layout';
import type { MonitoringClient } from './supabase';
import { parseWindow, type TopQueriesWindow, withWindow } from './timeWindow';
import { cutAtLimit, DEFAULT_SORT, latencySeverity, resolveSelection, type SelectedQuery } from './topQueries';
import { useAsync } from './useAsync';
import { useAutoRefresh } from './useAutoRefresh';
import { useCollectorStatus } from './useCollectorStatus';

export function App({ client }: { client: MonitoringClient }) {
  // From ?window= at start; an invalid value falls back to 15.
  const [windowMinutes, setWindowMinutes] = useState<TopQueriesWindow>(() => parseWindow(window.location.search));
  const [sort, setSort] = useState<TopQuerySort>(DEFAULT_SORT);
  // The row as it was when selected (and its window); resolveSelection swaps in the fresh row by statement_id.
  const [selected, setSelected] = useState<SelectedQuery | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  // One counter for "refresh everything": bumped by the timer and by the Refresh button. Each data area reloads on
  // a change only if its previous request has finished (useAsync's refreshSignal).
  const [refreshSignal, refreshAll] = useReducer((count: number) => count + 1, 0);
  useAutoRefresh(autoRefresh, REFRESH_SECONDS * 1000, refreshAll);

  // Keep ?window= in the URL so a link can be shared (this also rewrites an invalid value to 15).
  useEffect(() => {
    const search = withWindow(window.location.search, windowMinutes);
    if (search !== window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}${search}${window.location.hash}`);
    }
  }, [windowMinutes]);

  const status = useCollectorStatus(client, refreshSignal, !autoRefresh);
  // resetKey: a new window drops the rows (they belong to another window); a new sort keeps them while loading.
  // The result carries its sort, so the table can tell whether the rows on screen match the arrow (sortView), and
  // whether the list was cut (one row more than the limit was fetched).
  const topQueries = useAsync(
    async () => ({ ...cutAtLimit(await fetchTopQueries(client, sort, windowMinutes), TOP_QUERIES_LIMIT), sort }),
    [client, sort, windowMinutes],
    { refreshSignal, resetKey: windowMinutes },
  );
  const selection = resolveSelection(topQueries.data?.rows, selected, windowMinutes);

  // After a selection, scroll the detail into view (top first) if it doesn't fit on screen; focus stays on the row.
  // At the end of the page the browser stops early, which still shows the whole detail when it fits the screen.
  // `selected` is a new object on every selection and unchanged by refreshes, so this runs only after a selection.
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = detailRef.current;
    if (selected === null || section === null) {
      return;
    }
    if (needsScrollIntoView(section.getBoundingClientRect(), window.innerHeight)) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      section.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
    }
  }, [selected]);

  // "Clear": drop the selection and move focus to the first row (or the "Top queries" heading if the list is empty),
  // so it doesn't fall to <body> when the button disappears. Skeleton rows have no data-statement-id.
  const overviewRef = useRef<HTMLElement>(null);
  function clearSelection() {
    setSelected(null);
    const overview = overviewRef.current;
    const target =
      overview?.querySelector<HTMLElement>('tbody tr[data-statement-id]') ??
      overview?.querySelector<HTMLElement>('#top-queries-heading');
    target?.focus();
  }

  return (
    <div className="app">
      <header className="card app-header">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            db
          </span>
          <div>
            {/* The pill's text changes every second; next to the title it moves nothing else. */}
            <div className="title-line">
              <h1>Mini DB Monitor</h1>
              <StatusPill status={status} />
            </div>
            <p className="subtitle">PostgreSQL query load · last {windowMinutes} min</p>
          </div>
        </div>
        {/* One row: "updated …" (fixed-width slot), auto-refresh toggle, Refresh button. */}
        <div className="header-controls">
          <RefreshControls
            autoRefresh={autoRefresh}
            onAutoRefreshChange={setAutoRefresh}
            onRefresh={refreshAll}
            intervalSeconds={REFRESH_SECONDS}
            updatedAt={topQueries.loadedAt}
            busy={topQueries.loading}
          />
        </div>
      </header>

      <CollectorStatus status={status} />

      <main>
        <section className="overview" aria-labelledby="overview-heading" ref={overviewRef}>
          <div className="section-heading">
            <h2 id="overview-heading">Where is the database time going?</h2>
            <WindowSelector value={windowMinutes} onChange={setWindowMinutes} />
          </div>
          {/* KPI tiles + the "Top queries" card: one component, so they share the loading/empty/error states. */}
          <TopQueriesTable
            result={topQueries}
            status={status}
            windowMinutes={windowMinutes}
            sort={sort}
            onSortChange={setSort}
            selection={selection}
            onSelect={(row) => setSelected({ row, windowMinutes })}
          />
        </section>

        <section className="card detail-panel" aria-labelledby="query-detail-heading" ref={detailRef}>
          {/* One line: heading left, badge and "Clear" right. */}
          <div className="detail-heading">
            <h2 id="query-detail-heading">Query detail</h2>
            {selection.row ? (
              <div className="detail-heading-actions">
                {/* Same rule as the red mean (latencySeverity); text, so it is never colour alone. */}
                {latencySeverity(selection.row.mean_exec_time_ms) === 'very-slow' ? (
                  <span className="badge badge-danger">High mean latency</span>
                ) : null}
                {/* The name contains the visible word ("Clear"), so voice control users can say it. */}
                <button type="button" className="link" aria-label="Clear selection" onClick={clearSelection}>
                  Clear
                </button>
              </div>
            ) : null}
          </div>
          {selection.row && selection.windowMinutes !== null ? (
            // key: another statement remounts the detail, so its data starts empty (never the previous chart under
            // the new title); a refresh only bumps refreshSignal, so the same chart stays visible while reloading.
            <QueryDetail
              key={selection.row.statement_id}
              client={client}
              row={selection.row}
              inTopList={selection.inTopList}
              windowMinutes={selection.windowMinutes}
              refreshSignal={refreshSignal}
              dbNow={dbNowMs(status.data, secondsSince(status.loadedAt))}
            />
          ) : (
            <p className="placeholder">Select a query in the table to see its calls and latency over the last hour.</p>
          )}
        </section>
      </main>
    </div>
  );
}
