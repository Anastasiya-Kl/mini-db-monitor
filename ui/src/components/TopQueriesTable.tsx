import { type KeyboardEvent, type ReactNode, type Ref, useLayoutEffect, useRef } from 'react';
import { TOP_QUERIES_LIMIT, type TopQuerySort, type TopQuerySortColumn } from '../api';
import { formatAgo, formatCount, formatDuration, formatLocalTime, formatPercent } from '../format';
import type { CollectorHealth } from '../health';
import { type TopQueriesWindow, windowLabel } from '../timeWindow';
import {
  ariaSortFor,
  nextSort,
  oneLineSql,
  type Selection,
  shareBarPercent,
  sortView,
  statementKind,
  statementsLabel,
  summaryTiles,
  type TopQueriesData,
  VERY_SLOW_MS,
} from '../topQueries';
import type { CollectorStatus, TopQuery } from '../types';
import type { AsyncResult } from '../useAsync';
import { useCollectorHealth } from '../useNow';
import { ErrorState } from './ErrorState';
import { MeanTime } from './MeanTime';
import { SoftNote } from './SoftNote';
import { SkeletonTile, StatTile } from './StatTile';

type Props = {
  /** The rows and the sort they were loaded with. */
  result: AsyncResult<TopQueriesData>;
  /** Used for the empty state: "collector down" and "no queries ran" need different actions. */
  status: AsyncResult<CollectorStatus>;
  windowMinutes: TopQueriesWindow;
  /** The REQUESTED sort (App state); the headers show sortView's `shown` sort. */
  sort: TopQuerySort;
  onSortChange: (sort: TopQuerySort) => void;
  selection: Selection;
  onSelect: (row: TopQuery) => void;
};

const SORT_LABELS: Record<TopQuerySortColumn, string> = {
  calls: 'Calls',
  total_exec_time_ms: 'Total time',
  mean_exec_time_ms: 'Mean time',
};

export function TopQueriesTable(props: Props) {
  const { result, status, windowMinutes, sort: requestedSort, onSortChange, selection, onSelect } = props;
  const rows = result.data?.rows;
  const truncated = result.data?.truncated ?? false;
  const label = windowLabel(windowMinutes);
  // The arrow answers a click at once; the old rows are dimmed until the re-sorted ones arrive; after a failure the
  // arrow shows the order the rows really have (sortView). Clicks start from the SHOWN arrow, so they agree with it.
  const { shown: sort, resorting } = sortView(requestedSort, result.data?.sort, result.loading);
  // The same health and DB "now" as the header pill, on the same shared tick: the empty state's "last poll x s ago"
  // and the "Last seen" column keep counting between loads and always agree with the pill.
  const { health, dbNow } = useCollectorHealth(status);

  // Keep keyboard focus across refreshes. When new data reorders the rows, React moves DOM nodes, and a browser
  // drops focus from a node that is moved. So: read which row has focus DURING RENDER (before React touches the
  // DOM), and give it back after the commit, without scrolling.
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const focusedId = focusedRowId(tbodyRef.current);
  useLayoutEffect(() => {
    if (focusedId === undefined || tbodyRef.current === null) {
      return;
    }
    const row = tbodyRef.current.querySelector<HTMLElement>(`tr[data-statement-id="${focusedId}"]`);
    if (row !== null && document.activeElement !== row) {
      row.focus({ preventScroll: true });
    }
  });

  // An error only after this request really failed; never before the first answer.
  if (rows === undefined && result.error) {
    return (
      <TableCard count={null}>
        <ErrorState title="Couldn't load top queries" error={result.error} onRetry={result.reload} />
      </TableCard>
    );
  }
  // First load: skeleton tiles and a skeleton table, never an empty or error state. An empty list also waits for
  // the status (answered or failed): its message depends on it ("collector down" vs "no queries ran").
  const statusSettled = status.data !== undefined || status.error !== undefined;
  if (rows === undefined || (rows.length === 0 && !statusSettled)) {
    return (
      <>
        <p className="visually-hidden" role="status">
          Loading top queries…
        </p>
        <dl className="tiles kpi-tiles" aria-hidden="true">
          {KPI_LABELS.map((kpi) => (
            <SkeletonTile key={kpi} label={kpi} />
          ))}
        </dl>
        <TableCard count={null}>
          <QueriesTable label={label} sort={sort} onSortChange={onSortChange} busy>
            <SkeletonRows />
          </QueriesTable>
        </TableCard>
      </>
    );
  }

  // The share bars are scaled to the largest share, so the top row's bar is full width.
  const maxShare = Math.max(0, ...rows.map((row) => row.share_of_db_time_pct ?? 0));

  return (
    <>
      {/* KPI tiles: totals of the loaded rows; "in the top 50" / "50+" when the list is cut at the limit. */}
      <dl className="tiles kpi-tiles">
        {summaryTiles(rows, truncated).map((tile) => (
          <StatTile
            key={tile.label}
            label={tile.label}
            value={tile.value}
            hint={
              tile.sql === null ? (
                tile.hint
              ) : (
                // Which statement: one line of its SQL, cut with an ellipsis, the full text in the tooltip.
                <code className="tile-sql" title={tile.sql}>
                  {oneLineSql(tile.sql)}
                </code>
              )
            }
            reserveHint
          />
        ))}
      </dl>

      <TableCard count={statementsLabel(rows, truncated)}>
        {/* A refresh shows only the spinner in the header's Refresh button: no text line that pushes the table
            down. Errors are shown (and announced). */}
        {result.error ? (
          <ErrorState
            title="Couldn't refresh top queries; the list below is from the last successful load"
            error={result.error}
            onRetry={result.reload}
          />
        ) : null}

        {/* Not for an empty list: the empty state already says no queries ran. */}
        {selection.row && !selection.inTopList && rows.length > 0 ? (
          <p className="note">
            The selected query is not in this list (top 50 of the {label} by {SORT_LABELS[sort.column].toLowerCase()}).
            It stays selected; its details are below.
          </p>
        ) : null}

        {rows.length === 0 ? (
          <EmptyState health={health} label={label} />
        ) : (
          <QueriesTable
            label={label}
            sort={sort}
            onSortChange={onSortChange}
            busy={result.loading}
            resorting={resorting}
            tbodyRef={tbodyRef}
          >
            {rows.map((row, index) => (
              <QueryRow
                key={row.statement_id}
                row={row}
                rank={index + 1}
                selected={row.statement_id === selection.row?.statement_id}
                // Roving tabindex: ONE tab stop in the grid (the selected row, else the first); arrows move inside.
                tabStop={selection.inTopList ? row.statement_id === selection.row?.statement_id : index === 0}
                maxShare={maxShare}
                dbNow={dbNow}
                onSelect={onSelect}
              />
            ))}
          </QueriesTable>
        )}
      </TableCard>
    </>
  );
}

const KPI_LABELS = ['Total DB time', 'Calls', 'Top statement'];

/** The white card around the table: title "Top queries" and the statement count on the right. */
function TableCard({ count, children }: { count: string | null; children: ReactNode }) {
  return (
    <div className="card table-card">
      <div className="card-heading">
        {/* tabIndex -1: "Clear" in the detail sends focus here when the list has no rows. */}
        <h3 id="top-queries-heading" tabIndex={-1}>
          Top queries
        </h3>
        {count === null ? null : <span className="card-heading-aside">{count}</span>}
      </div>
      {children}
    </div>
  );
}

/**
 * The table frame (caption, columns, sortable header), shared by the real table and the first-load skeleton, so
 * both have exactly the same header and column widths.
 * No scroll wrapper on purpose: the page scrolls, so the sticky header sticks to the viewport (a wrapper with
 * overflow would become the scroll container and the header would never stick).
 * role="grid": rows are focusable and selectable (aria-selected is only defined for grid rows).
 */
function QueriesTable(props: {
  label: string;
  sort: TopQuerySort;
  onSortChange: (sort: TopQuerySort) => void;
  /** Rows are loading: aria-busy on the body (the only place it is set). */
  busy: boolean;
  /** A re-sort is in flight: the old rows stay, dimmed. */
  resorting?: boolean;
  tbodyRef?: Ref<HTMLTableSectionElement>;
  children: ReactNode;
}) {
  const { label, sort, onSortChange, busy, resorting = false, tbodyRef, children } = props;
  return (
    <table role="grid" className="top-queries" aria-label={`Top queries, ${label}`}>
      {/* The footer line (caption-side: bottom): what the list is, plus the keyboard and colour hints. */}
      <caption className="table-footer">
        Top {TOP_QUERIES_LIMIT} statements by {SORT_LABELS[sort.column].toLowerCase()} · ↑↓ move · Enter open · red
        mean: ≥ {VERY_SLOW_MS / 1000} s
      </caption>
      {/* The query column takes the remaining width; the others are fixed so numbers are never cut. */}
      <colgroup>
        <col className="col-rank" />
        <col />
        <col className="col-calls" />
        <col className="col-time" />
        <col className="col-time" />
        <col className="col-share" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="rank">
            <span aria-hidden="true">#</span>
            <span className="visually-hidden">Rank</span>
          </th>
          <th scope="col">Query</th>
          <SortableHeader column="calls" sort={sort} onSortChange={onSortChange} />
          <SortableHeader
            column="total_exec_time_ms"
            sort={sort}
            onSortChange={onSortChange}
            title="Time includes waiting for locks (and I/O): a long time can be a query blocked by another transaction, not CPU work."
          />
          <SortableHeader
            column="mean_exec_time_ms"
            sort={sort}
            onSortChange={onSortChange}
            title={`Mean time per call. Shown in red from ${VERY_SLOW_MS / 1000} s.`}
          />
          {/* Two labels: the full one, and "Share" for the narrow step where the column is 5rem (CSS switches;
              the full name stays for screen readers and in the tooltip). */}
          <th scope="col" className="share-cell" title="Share of DB time">
            <span className="th-full">Share of DB time</span>
            <span className="th-short" aria-hidden="true">
              Share
            </span>
          </th>
        </tr>
      </thead>
      {/* Dimmed by colour (muted text, AA in both themes): no skeleton (the rows exist), and nothing changes size. */}
      <tbody ref={tbodyRef} className={resorting ? 'resorting' : undefined} aria-busy={busy}>
        {children}
      </tbody>
    </table>
  );
}

const SKELETON_ROWS = 8;

/**
 * Placeholder rows with the real two-line row height: the same td height, and the same fixed-height query line
 * (.query-line) and meta line (.row-meta) as a real row. Hidden from screen readers.
 */
function SkeletonRows() {
  return Array.from({ length: SKELETON_ROWS }, (_, index) => (
    <tr key={index} className="skeleton-row" aria-hidden="true">
      <td className="rank">
        <span className="skeleton skeleton-text" style={{ width: '1.4em' }} />
      </td>
      <td className="query-cell">
        <div className="query-line">
          {/* Varied widths, so it reads as SQL of different lengths rather than a grid of bars. */}
          <span className="skeleton skeleton-pill" style={{ width: `${45 + ((index * 23) % 40)}%` }} />
        </div>
        <div className="row-meta">
          <span className="skeleton skeleton-text" style={{ width: '10em' }} />
        </div>
      </td>
      {[0, 1, 2].map((column) => (
        <td key={column} className="num">
          <span className="skeleton skeleton-text" style={{ width: '60%' }} />
        </td>
      ))}
      <td className="share-cell">
        <span className="skeleton skeleton-text" style={{ width: '85%' }} />
      </td>
    </tr>
  ));
}

function SortableHeader(props: {
  column: TopQuerySortColumn;
  sort: TopQuerySort;
  onSortChange: (sort: TopQuerySort) => void;
  /** Optional explanation on hover. */
  title?: string;
}) {
  const { column, sort, onSortChange, title } = props;
  const direction = ariaSortFor(sort, column);
  return (
    <th scope="col" className="num" aria-sort={direction} title={title}>
      <button type="button" className="sort" onClick={() => onSortChange(nextSort(sort, column))}>
        {SORT_LABELS[column]}
        {/* ▼/▲ on the sorted column; a faint ↕ says the others can be sorted too. aria-sort carries the meaning. */}
        <span aria-hidden="true" className={direction === undefined ? 'sort-indicator sort-indicator-idle' : 'sort-indicator'}>
          {direction === 'descending' ? '▼' : direction === 'ascending' ? '▲' : '↕'}
        </span>
      </button>
    </th>
  );
}

function QueryRow(props: {
  row: TopQuery;
  /** 1-based position in the current sort order, shown as "01". */
  rank: number;
  selected: boolean;
  tabStop: boolean;
  maxShare: number;
  dbNow: number | undefined;
  onSelect: (row: TopQuery) => void;
}) {
  const { row, rank, selected, tabStop, maxShare, dbNow, onSelect } = props;
  const share = shareBarPercent(row.share_of_db_time_pct, maxShare);
  const lastSeenAgo = dbNow === undefined ? undefined : (dbNow - Date.parse(row.last_seen)) / 1000;
  const kind = statementKind(row.query);
  const classes = [selected ? 'selected' : '', kind === 'session' ? 'kind-session' : ''].filter(Boolean).join(' ');

  return (
    <tr
      data-statement-id={row.statement_id}
      tabIndex={tabStop ? 0 : -1}
      aria-selected={selected}
      className={classes || undefined}
      onClick={() => onSelect(row)}
      onKeyDown={(event) => onRowKeyDown(event, () => onSelect(row))}
    >
      <td className="rank">{String(rank).padStart(2, '0')}</td>
      {/* Two lines: the SQL (one line, cut with an ellipsis, full text in the tooltip) and "role · last seen".
          This replaces the separate Role and Last seen columns. */}
      <td className="query-cell">
        <div className="query-line">
          {/* The tag comes first, so it stays visible when the SQL is cut off. DDL is tagged but not muted. */}
          {kind === 'session' ? (
            <span
              className="tag tag-session"
              title="SESSION: connection or transaction command (BEGIN, COMMIT, SET...); rarely the cause"
            >
              session
            </span>
          ) : null}
          {kind === 'ddl' ? (
            <span
              className="tag tag-ddl"
              title="DDL: schema change (CREATE, ALTER, DROP, GRANT...); often the cause of a sudden change"
            >
              DDL
            </span>
          ) : null}
          <code className="sql-pill" title={row.query}>
            {oneLineSql(row.query)}
          </code>
        </div>
        <div className="row-meta">
          {row.rolname} · last seen{' '}
          <time dateTime={row.last_seen} title={formatLocalTime(row.last_seen)}>
            {lastSeenAgo === undefined ? formatLocalTime(row.last_seen) : formatAgo(lastSeenAgo)}
          </time>
        </div>
      </td>
      <td className="num">{formatCount(row.calls)}</td>
      <td className="num">{formatDuration(row.total_exec_time_ms)}</td>
      <td className="num">
        <MeanTime ms={row.mean_exec_time_ms} />
      </td>
      <td className="share-cell">
        <span className="share">
          <span className="share-track" aria-hidden="true">
            <span className="share-bar" style={{ width: `${share}%` }} />
          </span>
          <span className="share-value">{formatPercent(row.share_of_db_time_pct)}</span>
        </span>
      </td>
    </tr>
  );
}

/** The statement_id of the row that has keyboard focus, if focus is inside this table body. */
function focusedRowId(tbody: HTMLElement | null): string | undefined {
  const active = document.activeElement;
  return tbody !== null && active instanceof HTMLElement && tbody.contains(active)
    ? active.dataset.statementId
    : undefined;
}

/** Enter/Space select the focused row; arrow keys move between rows (Tab leaves the table). */
function onRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, select: () => void) {
  const row = event.currentTarget;
  const target =
    event.key === 'ArrowDown' ? row.nextElementSibling : event.key === 'ArrowUp' ? row.previousElementSibling : null;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault(); // Space would scroll the page
    select();
  } else if (target instanceof HTMLElement) {
    event.preventDefault();
    target.focus();
  }
}

/**
 * Two different empty lists: the collector isn't delivering, or the database really had no (visible) queries.
 * Not live regions: their "x s ago" text changes on every refresh and would be re-announced each time.
 */
function EmptyState({ health, label }: { health: CollectorHealth; label: string }) {
  switch (health.kind) {
    case 'never':
      return (
        <SoftNote>
          No data yet: <strong>the collector has never polled</strong>. Start it, and the first queries appear two
          polls later (the first poll only records a baseline).
        </SoftNote>
      );
    case 'down':
      return (
        <SoftNote>
          No data for the {label} because <strong>the collector looks down</strong> (last poll{' '}
          {formatAgo(health.ageSeconds)}). This says nothing about the database; check the collector first.
        </SoftNote>
      );
    case 'ok':
      return health.baselineOnly ? (
        <SoftNote>
          The collector has only taken its first (baseline) poll. Queries appear after the next poll, in about{' '}
          {health.pollIntervalSeconds} s.
        </SoftNote>
      ) : (
        <SoftNote>
          <strong>No queries ran in the {label}</strong> (apart from the hidden Supabase platform roles). The collector
          is running: last poll {formatAgo(health.ageSeconds)}.
        </SoftNote>
      );
    case 'unknown':
      return <SoftNote>No queries in the {label}. The collector status is unknown (see above).</SoftNote>;
    case 'outdated':
      return (
        <SoftNote>
          No queries in the {label}. The last collector status is from {formatAgo(health.answerAgeSeconds)}, too old to
          tell whether the collector is running.
        </SoftNote>
      );
  }
}
