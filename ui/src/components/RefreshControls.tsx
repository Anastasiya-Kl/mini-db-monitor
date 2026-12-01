import { formatAgo } from '../format';
import { secondsSince } from '../health';
import { useNow } from '../useNow';

type Props = {
  autoRefresh: boolean;
  onAutoRefreshChange: (on: boolean) => void;
  onRefresh: () => void;
  intervalSeconds: number;
  /** performance.now() of the table's last successful load. */
  updatedAt: number | undefined;
  /**
   * The table is loading: the Refresh button shows a spinner and ignores clicks. This spinner is THE refresh
   * indicator for the page (no "Refreshing…" lines that push content down); the chart has its own small one.
   */
  busy: boolean;
};

/**
 * "Updated 5 s ago", the auto-refresh switch and the Refresh button. The "Updated" text is plain text, not a live
 * region: it changes every second and must not be read out.
 */
export function RefreshControls({ autoRefresh, onAutoRefreshChange, onRefresh, intervalSeconds, updatedAt, busy }: Props) {
  const now = useNow(); // the page's shared clock, so this ticks together with the status pill
  const updated = updatedAt === undefined ? 'not loaded yet' : `updated ${formatAgo(secondsSince(updatedAt, now))}`;
  // Paused is said in words, so a stale "updated 47 s ago" is never mistaken for a live page.
  const text = autoRefresh ? capitalize(updated) : `Auto-refresh paused · ${updated}`;

  return (
    <div className="refresh-controls">
      {/* A fixed-width, right-aligned slot (wide enough for "Auto-refresh paused · updated 59 min ago"), so the
          toggle and the Refresh button never move when the text changes. */}
      <span className="updated-text" title="When this page last fetched data">
        {text}
      </span>
      {/* On purpose the status is NOT paused (it checks itself every 15 s): a frozen "Running" would be worse. */}
      <label className="switch" title="Pauses the table and chart. Collector status keeps updating.">
        Auto-refresh ({intervalSeconds} s)
        {/* A real checkbox (keyboard, forms, labels); role="switch" makes screen readers say "on/off". */}
        <input
          type="checkbox"
          role="switch"
          checked={autoRefresh}
          onChange={(event) => onAutoRefreshChange(event.target.checked)}
        />
      </label>
      {/* aria-disabled, not disabled: disabling a focused button would throw keyboard focus to <body>. */}
      <button
        type="button"
        className="refresh-button"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) {
            onRefresh();
          }
        }}
      >
        {/* One fixed-size slot: a refresh icon when idle, the spinner while loading. The button never changes
            width, so nothing in the header moves when a refresh starts. */}
        <span className="refresh-icon-slot" aria-hidden="true">
          {busy ? (
            <span className="spinner" />
          ) : (
            <svg viewBox="0 0 16 16" width="13" height="13" focusable="false">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          )}
        </span>
        Refresh
      </button>
    </div>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
