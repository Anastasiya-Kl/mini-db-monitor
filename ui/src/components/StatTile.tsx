import type { ReactNode } from 'react';

import { Quantity } from './Quantity';

type Props = {
  label: string;
  /** A formatted string shows its units smaller and muted (Quantity); a node (e.g. a red MeanTime) is shown as is. */
  value: ReactNode;
  /** Optional small line under the value, e.g. "in the top 50", or the top statement's SQL. */
  hint?: ReactNode;
  /** Reserve the hint line even when there is no hint, so tiles in one row have the same height. */
  reserveHint?: boolean;
};

/**
 * One small stat: label, value, optional hint. Used inside a <dl className="tiles">; the div grouping a dt with its
 * dd is valid inside a dl, so screen readers read "label: value".
 */
export function StatTile({ label, value, hint, reserveHint = false }: Props) {
  return (
    <div className="tile">
      <dt>{label}</dt>
      <dd className="tile-value">{typeof value === 'string' ? <Quantity text={value} /> : value}</dd>
      {hint ? <dd className="tile-hint">{hint}</dd> : reserveHint ? <dd className="tile-hint" aria-hidden="true" /> : null}
    </div>
  );
}

/** A tile while its numbers load: the real label, grey bars where the value and hint will be (same heights). */
export function SkeletonTile({ label }: { label: string }) {
  return (
    <div className="tile" aria-hidden="true">
      <dt>{label}</dt>
      <dd className="tile-value">
        <span className="skeleton skeleton-text" style={{ width: '60%' }} />
      </dd>
      <dd className="tile-hint">
        <span className="skeleton skeleton-text" style={{ width: '45%' }} />
      </dd>
    </div>
  );
}
