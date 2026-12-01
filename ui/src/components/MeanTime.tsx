import { formatDuration } from '../format';
import { latencySeverity } from '../topQueries';
import { Quantity } from './Quantity';

/**
 * A mean time; from 1 s in bold red. Colour is not the only signal: bold weight on screen, and screen readers hear
 * "(very slow)". Used in the table and the detail tile, where `big` shows the unit smaller and muted.
 */
export function MeanTime({ ms, big = false }: { ms: number; big?: boolean }) {
  const verySlow = latencySeverity(ms) === 'very-slow';
  const text = formatDuration(ms);
  return (
    <span className={verySlow ? 'sev-very-slow' : undefined}>
      {big ? <Quantity text={text} /> : text}
      {verySlow ? <span className="visually-hidden"> (very slow)</span> : null}
    </span>
  );
}
