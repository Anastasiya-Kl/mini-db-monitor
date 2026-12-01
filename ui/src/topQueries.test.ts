import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ariaSortFor,
  cutAtLimit,
  DEFAULT_SORT,
  latencySeverity,
  nextSort,
  oneLineSql,
  resolveSelection,
  shareBarPercent,
  sortView,
  statementKind,
  summarize,
  statementsLabel,
  summaryTiles,
} from './topQueries.ts';
import type { TopQuery } from './types.ts';

function row(statementId: number, totalMs: number): TopQuery {
  return {
    statement_id: statementId,
    queryid: String(1000 + statementId),
    rolname: 'postgres',
    query: 'SELECT 1',
    calls: 1,
    total_exec_time_ms: totalMs,
    mean_exec_time_ms: totalMs,
    share_of_db_time_pct: 10,
    last_seen: '2026-11-30T18:32:00Z',
  };
}

// A multi-line, indented statement must fit one table row and still read naturally.
test('oneLineSql collapses newlines, tabs and runs of spaces', () => {
  assert.equal(
    oneLineSql('SELECT o.id,\n       sum(i.qty)\n\tFROM   orders o\n  WHERE o.id = $1  '),
    'SELECT o.id, sum(i.qty) FROM orders o WHERE o.id = $1',
  );
});

// An on-call engineer looks for the worst first, so every column starts with the biggest values.
test('the default sort is total time, biggest first', () => {
  assert.deepEqual(DEFAULT_SORT, { column: 'total_exec_time_ms', ascending: false });
});

test('clicking the sorted column flips the direction; another column starts biggest first', () => {
  assert.deepEqual(nextSort(DEFAULT_SORT, 'total_exec_time_ms'), { column: 'total_exec_time_ms', ascending: true });
  assert.deepEqual(nextSort({ column: 'calls', ascending: true }, 'mean_exec_time_ms'), {
    column: 'mean_exec_time_ms',
    ascending: false,
  });
});

// aria-sort belongs on the one sorted header only; the others carry no attribute.
test('ariaSortFor marks only the sorted column', () => {
  assert.equal(ariaSortFor(DEFAULT_SORT, 'total_exec_time_ms'), 'descending');
  assert.equal(ariaSortFor({ column: 'calls', ascending: true }, 'calls'), 'ascending');
  assert.equal(ariaSortFor(DEFAULT_SORT, 'calls'), undefined);
});

// After a refresh the selected row's numbers must be the new ones, found by statement_id, and they belong to the
// window currently shown.
test('a selected statement still in the list resolves to its fresh row in the current window', () => {
  const fresh = row(7, 900);
  assert.deepEqual(resolveSelection([row(1, 50), fresh], { row: row(7, 100), windowMinutes: 60 }, 15), {
    row: fresh,
    inTopList: true,
    windowMinutes: 15,
  });
});

// The detail must not vanish when the statement drops out of the list (after a refresh or a window change); the
// table says so, and its numbers keep the label of the window they were measured in.
test('a selected statement that left the list stays selected with the window it was selected in', () => {
  const selected = row(7, 100);
  assert.deepEqual(resolveSelection([row(1, 50)], { row: selected, windowMinutes: 60 }, 5), {
    row: selected,
    inTopList: false,
    windowMinutes: 60,
  });
});

test('no selection, or no rows loaded yet, gives nothing to report', () => {
  assert.deepEqual(resolveSelection([row(1, 50)], null, 15), { row: null, inTopList: false, windowMinutes: null });
  const selected = row(7, 100);
  assert.deepEqual(resolveSelection(undefined, { row: selected, windowMinutes: 60 }, 5), {
    row: selected,
    inTopList: true,
    windowMinutes: 60,
  });
});

// The bar is scaled to the largest share in the list, so the top row reads clearly (its % label stays the real one).
test('shareBarPercent scales to the largest share: top row = 100, half of it = 50', () => {
  assert.equal(shareBarPercent(40, 40), 100);
  assert.equal(shareBarPercent(20, 40), 50);
});

// A width in % must stay inside 0..100, and nonsense (no share, no max) draws no bar rather than a wrong one.
test('shareBarPercent clamps and treats missing values as 0', () => {
  assert.equal(shareBarPercent(null, 40), 0);
  assert.equal(shareBarPercent(10, null), 0);
  assert.equal(shareBarPercent(10, 0), 0);
  assert.equal(shareBarPercent(-3, 40), 0);
  assert.equal(shareBarPercent(50, 40), 100);
});

// Session statements are noise an engineer can skip; DDL is what they must notice (the DROP INDEX of story 2);
// everything else is a query. Only the first keyword counts, after any leading comments.
test('statementKind: transaction control and session settings are "session"', () => {
  for (const sql of ['BEGIN', 'begin', 'START TRANSACTION', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT s1',
    'RELEASE SAVEPOINT s1', 'SET search_path = public', 'Set LOCAL work_mem = $1', 'RESET ALL', 'DISCARD ALL',
    'SHOW work_mem', 'LISTEN jobs', 'NOTIFY pgrst, $1']) {
    assert.equal(statementKind(sql), 'session', sql);
  }
});

test('statementKind: schema changes and maintenance are "ddl"', () => {
  for (const sql of ['CREATE INDEX idx ON orders (customer_id)', 'DROP INDEX IF EXISTS idx_orders_customer_id',
    'alter table orders add column x int', 'TRUNCATE t', 'COMMENT ON TABLE t IS $1', 'GRANT SELECT ON t TO anon',
    'REVOKE ALL ON t FROM anon', 'VACUUM ANALYZE orders', 'ANALYZE orders', 'REINDEX INDEX idx']) {
    assert.equal(statementKind(sql), 'ddl', sql);
  }
});

// DO is an anonymous code block: it can contain anything (a loop of SELECTs as easily as DDL), so it gets no tag.
test('statementKind: reads, writes and DO blocks are "query", also with a WITH clause', () => {
  for (const sql of ['SELECT 1', 'select * from orders where id = $1', 'WITH x AS (SELECT 1) SELECT * FROM x',
    'INSERT INTO t VALUES ($1)', 'UPDATE products SET price = price WHERE id = $1', 'DELETE FROM t',
    'MERGE INTO t USING s ON true WHEN MATCHED THEN DO NOTHING', 'CALL p()', 'DO $$ BEGIN NULL; END $$', '']) {
    assert.equal(statementKind(sql), 'query', sql);
  }
});

// pg_stat_statements keeps leading comments (e.g. from an SQL editor); they must not hide the real keyword.
test('statementKind skips leading whitespace and comments', () => {
  assert.equal(statementKind('\n  -- weekly report\n  SELECT 1'), 'query');
  assert.equal(statementKind('/* migration 003 */ ALTER TABLE t ADD x int'), 'ddl');
  assert.equal(statementKind('-- a\n/* b\n c */\tBEGIN'), 'session');
});

// One level only: from 1 s the mean is "very slow" (red). A lower amber level flagged one-off migrations (a 247 ms
// DO block) that aren't worth anyone's attention at 3 AM. The boundary belongs to "very slow".
test('latencySeverity: one threshold at 1 s', () => {
  assert.equal(latencySeverity(0.6), 'normal');
  assert.equal(latencySeverity(247), 'normal');
  assert.equal(latencySeverity(999.9), 'normal');
  assert.equal(latencySeverity(1000), 'very-slow');
  assert.equal(latencySeverity(5300), 'very-slow');
});

// Summary tiles are computed from the loaded rows. DB time stays exact when the list is cut at the limit, because
// every row's share is computed by the database over ALL visible statements: total = row total / share × 100.
test('summarize: exact DB time from the share when the list is cut at the limit', () => {
  const rows = [
    { ...row(1, 300), calls: 10, share_of_db_time_pct: 30 },
    { ...row(2, 200), calls: 5, share_of_db_time_pct: 20 },
  ];
  assert.deepEqual(summarize(rows, true), { dbTimeMs: 1000, calls: 15, topShare: 30, statements: 2, truncated: true });
});

// The API fetches limit + 1 rows, so exactly `limit` rows is a complete list and only one more means "cut".
test('cutAtLimit: exactly 50 rows is the whole list; 51 means it was cut (shown: 50, "50+")', () => {
  const rowsOf = (count: number) => Array.from({ length: count }, (_, i) => row(i + 1, 10));

  const exactly50 = cutAtLimit(rowsOf(50), 50);
  assert.equal(exactly50.rows.length, 50);
  assert.equal(exactly50.truncated, false);
  assert.equal(statementsLabel(exactly50.rows, exactly50.truncated, 'en-US'), '50 statements');

  const fetched51 = cutAtLimit(rowsOf(51), 50);
  assert.equal(fetched51.rows.length, 50);
  assert.equal(fetched51.truncated, true);
  assert.equal(statementsLabel(fetched51.rows, fetched51.truncated, 'en-US'), '50+ statements');
  assert.equal(summaryTiles(fetched51.rows, fetched51.truncated, 'en-US')[1]?.hint, 'in the top 50');
});

// The tiles above the table: DB time, calls and the top share; a cut list says "in the top N" and "N+".
test('summaryTiles: total DB time, calls and top share; a cut list says "in the top N" and "N+"', () => {
  const rows = [
    { ...row(1, 843_000), calls: 30_000, share_of_db_time_pct: 33.8 },
    { ...row(2, 1_000), calls: 722, share_of_db_time_pct: 0.1 },
  ];
  assert.deepEqual(summaryTiles(rows, false, 'en-US'), [
    { label: 'Total DB time', value: '14 min 4 s', hint: 'across 2 statements', sql: null }, // 843 s + 1 s
    { label: 'Calls', value: '30,722', hint: null, sql: null },
    { label: 'Top statement', value: '33.8 % of DB time', hint: null, sql: 'SELECT 1' },
  ]);
  assert.deepEqual(summaryTiles(rows, true, 'en-US'), [
    { label: 'Total DB time', value: '41 min 34 s', hint: 'across 2+ statements', sql: null },
    { label: 'Calls', value: '30,722', hint: 'in the top 2', sql: null },
    { label: 'Top statement', value: '33.8 % of DB time', hint: null, sql: 'SELECT 1' },
  ]);
});

// The top statement is the one with the largest SHARE: when the table is sorted by calls, row 01 is another one.
test('summaryTiles names the statement with the largest share, wherever it is in the list', () => {
  const rows = [
    { ...row(1, 10), query: 'SELECT chatty', calls: 9_000, share_of_db_time_pct: 5 },
    { ...row(2, 900), query: 'SELECT slow', calls: 3, share_of_db_time_pct: 90 },
  ];
  assert.equal(summaryTiles(rows, false, 'en-US')[2]?.sql, 'SELECT slow');
});

// An empty window: a muted dash, no "0 ms across 0 statements".
test('summaryTiles for an empty window: dashes and no sub-lines', () => {
  assert.deepEqual(
    summaryTiles([], false, 'en-US').map((tile) => [tile.value, tile.hint, tile.sql]),
    [
      ['–', null, null],
      ['–', null, null],
      ['–', null, null],
    ],
  );
});

test('statementsLabel: singular, plural, and "N+" when the list was cut', () => {
  assert.equal(statementsLabel([row(1, 5)], false, 'en-US'), '1 statement');
  assert.equal(statementsLabel([row(1, 5), row(2, 5)], false, 'en-US'), '2 statements');
  assert.equal(statementsLabel([row(1, 5), row(2, 5)], true, 'en-US'), '2+ statements');
});

test('summarize: below the limit everything is a plain sum; no rows gives zeros', () => {
  const rows = [
    { ...row(1, 300), calls: 10, share_of_db_time_pct: 60 },
    { ...row(2, 200), calls: 5, share_of_db_time_pct: 40 },
  ];
  assert.deepEqual(summarize(rows, false), { dbTimeMs: 500, calls: 15, topShare: 60, statements: 2, truncated: false });
  assert.deepEqual(summarize([], false), { dbTimeMs: 0, calls: 0, topShare: null, statements: 0, truncated: false });
});

// Re-sorting under load takes seconds: the arrow must answer the click at once, and must never lie afterwards.
const BY_TOTAL = { column: 'total_exec_time_ms', ascending: false } as const;
const BY_MEAN = { column: 'mean_exec_time_ms', ascending: false } as const;

test('sortView: nothing loaded yet, or rows already in the requested order: show it, no dimming', () => {
  assert.deepEqual(sortView(BY_MEAN, undefined, true), { shown: BY_MEAN, resorting: false });
  assert.deepEqual(sortView(BY_MEAN, { ...BY_MEAN }, true), { shown: BY_MEAN, resorting: false }); // a plain refresh
});

test('sortView: a re-sort in flight shows the NEW arrow at once and dims the old rows', () => {
  assert.deepEqual(sortView(BY_MEAN, BY_TOTAL, true), { shown: BY_MEAN, resorting: true });
});

test('sortView: a failed re-sort falls back to the arrow the rows really have', () => {
  assert.deepEqual(sortView(BY_MEAN, BY_TOTAL, false), { shown: BY_TOTAL, resorting: false });
});
