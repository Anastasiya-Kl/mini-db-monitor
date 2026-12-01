import { useEffect } from 'react';
import { formatAgo } from '../format';
import { statusTitle } from '../health';
import type { CollectorStatus } from '../types';
import type { AsyncResult } from '../useAsync';
import { useCollectorHealth } from '../useNow';

/** The pill's age is the collector's (its last poll), not this page's: the "updated …" text is the page's. */
const PILL_TITLE = 'When the collector last read pg_stat_statements';

/**
 * The collector's health as a pill in the header (colour AND text), and in the browser tab's title. Not a live
 * region: its age ticks every second; the "down" banner below the header is what screen readers announce.
 */
export function StatusPill({ status }: { status: AsyncResult<CollectorStatus> }) {
  const { health } = useCollectorHealth(status);
  const title = statusTitle(health);

  useEffect(() => {
    document.title = title;
  }, [title]);

  switch (health.kind) {
    case 'ok':
      return (
        <span title={PILL_TITLE} className="pill pill-ok">
          <span className="pill-dot" aria-hidden="true" />
          Running · last poll {formatAgo(health.ageSeconds)}
        </span>
      );
    case 'down':
      return (
        <span title={PILL_TITLE} className="pill pill-down">
          <span className="pill-dot" aria-hidden="true" />
          Down · last poll {formatAgo(health.ageSeconds)}
        </span>
      );
    case 'never':
      return <span title={PILL_TITLE} className="pill pill-neutral">Never polled</span>;
    case 'outdated':
      // We have an answer, but it is old (the tab was hidden, or the refresh hasn't answered yet): say how old,
      // in grey. Not red (our silence is not the collector's), and not a skeleton (that means "no answer yet").
      return <span title={PILL_TITLE} className="pill pill-neutral">Status as of {formatAgo(health.answerAgeSeconds)}</span>;
    case 'unknown':
      return !status.loading ? (
        <span title={PILL_TITLE} className="pill pill-neutral">Status unknown</span>
      ) : (
        // No answer yet and the first request is in flight: a skeleton, never a colour. Requests time out (api.ts),
        // so this can't last forever. The invisible text gives it the size of a real pill, so the header doesn't
        // jump when the answer arrives.
        <span title={PILL_TITLE} className="pill pill-skeleton skeleton">
          <span className="visually-hidden">Checking the collector…</span>
          <span className="pill-dot pill-skeleton-sizer" aria-hidden="true" />
          <span className="pill-skeleton-sizer" aria-hidden="true">
            Running · last poll 15 s ago
          </span>
        </span>
      );
  }
}
