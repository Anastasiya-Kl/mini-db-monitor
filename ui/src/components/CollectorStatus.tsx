import { ApiError } from '../api';
import { describeError } from '../errors';
import { formatAgo, formatLocalTime } from '../format';
import type { CollectorHealth } from '../health';
import type { CollectorStatus as CollectorStatusRow } from '../types';
import type { AsyncResult } from '../useAsync';
import { useCollectorHealth } from '../useNow';
import { ErrorState } from './ErrorState';

/** The longest top-queries window: a reset inside it makes one interval in the table lower than reality. */
const RESET_NOTE_WINDOW_SECONDS = 60 * 60;

/** The banners and notes for the collector status that useCollectorStatus loads (one answer for the whole page). */
export function CollectorStatus({ status }: { status: AsyncResult<CollectorStatusRow> }) {
  // The same computed health as the header pill and the table's empty state (one clock, one function).
  const { health, dbNow } = useCollectorHealth(status);

  // The current state is the header's StatusPill; this area only shows what needs attention: errors, the down /
  // never-polled banners, and the baseline / reset notes.
  if (status.data === undefined) {
    return status.error ? (
      <section aria-label="Collector status" className="status">
        <ErrorState title="Couldn't load the collector status" error={status.error} onRetry={status.reload} />
      </section>
    ) : null;
  }

  return (
    <section aria-label="Collector status" className="status">
      <StatusLine row={status.data} health={health} dbNow={dbNow} />
      {status.error ? <StatusRefreshError error={status.error} onRetry={status.reload} /> : null}
    </section>
  );
}

/** A failed status refresh: a small note with the human line first, the raw error below in monospace, and Retry. */
function StatusRefreshError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const described = describeError(error instanceof ApiError ? error : { message: error.message });
  return (
    <div className="muted small" role="alert">
      <p className="status-error-line">
        Couldn't refresh the status{described.title ? `: ${described.title}` : ''}; showing the last known state.{' '}
        <button type="button" className="link" onClick={onRetry}>
          Retry
        </button>
      </p>
      <p className="status-error-detail">
        <code>{described.detail}</code>
      </p>
    </div>
  );
}

function StatusLine(props: { row: CollectorStatusRow; health: CollectorHealth; dbNow: number | undefined }) {
  const { row, health, dbNow: now } = props;
  if (health.kind === 'unknown' || health.kind === 'outdated') {
    // No answer, or one too old to judge (hidden tab, slow or failing refresh): the pill says "Status as of …";
    // no banner until a fresh answer arrives. A failed refresh has its own message below.
    return null;
  }
  if (health.kind === 'never') {
    return (
      <div className="banner banner-danger" role="alert">
        <strong>The collector has never polled.</strong> There is no data yet. Start it with{' '}
        <code>java -jar collector/target/collector.jar</code>.
      </div>
    );
  }

  const resetAgeSeconds =
    row.last_global_reset_at && now !== undefined ? (now - Date.parse(row.last_global_reset_at)) / 1000 : undefined;

  return (
    <>
      {health.kind === 'down' ? (
        // The alert's text must stay constant while it is shown, or screen readers would re-announce it every
        // second; so the ticking "x min ago" sits outside the announced text.
        <div className="banner banner-danger">
          <span role="alert">
            <strong>The collector looks down: no poll since {formatLocalTime(health.lastPollAt)}.</strong> The numbers
            below stop at that time.
          </span>{' '}
          <span aria-hidden="true">({formatAgo(health.ageSeconds)})</span>
        </div>
      ) : null}

      {health.baselineOnly ? (
        <p className="note">
          The last poll was the first one (baseline): it only records the starting counters. Query data appears after
          the next poll.
        </p>
      ) : null}

      {row.last_global_reset_at && resetAgeSeconds !== undefined && resetAgeSeconds <= RESET_NOTE_WINDOW_SECONDS ? (
        <p className="note">
          pg_stat_statements was reset at {formatLocalTime(row.last_global_reset_at)} ({formatAgo(resetAgeSeconds)}).
          Work between the poll before it and the reset could not be counted, so that interval reads lower than
          reality.
        </p>
      ) : null}
    </>
  );
}
