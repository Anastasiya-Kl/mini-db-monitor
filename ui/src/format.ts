// Number and time formatting for a reader at 3 AM: units always shown, thousands separators, and precision that
// adapts so small values stay readable. `locale` and `timeZone` are parameters only so tests are deterministic;
// the app passes nothing and gets the browser's locale and time zone.

const NONE = '–';

function decimal(value: number, maxFractionDigits: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxFractionDigits }).format(value);
}

/** 1234567 → "1,234,567". */
export function formatCount(value: number, locale?: string): string {
  return Number.isFinite(value) ? decimal(value, 0, locale) : NONE;
}

/** Decimals for about three significant digits: 1.53, 45.7, 612. */
function threeDigits(value: number): number {
  return value < 10 ? 2 : value < 100 ? 1 : 0;
}

/**
 * Microseconds below 1 ms ("1.5 µs", "612 µs"), milliseconds below 1 s, seconds above, then "2 min 5 s" and
 * "1 h 5 min" for long totals. The thresholds sit just below the next unit so rounding never shows "1,000 µs",
 * "1,000 ms" or "60.0 s". Exactly 0 reads "0 ms".
 */
export function formatDuration(ms: number, locale?: string): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return NONE;
  }
  if (ms > 0 && ms < 0.9995) {
    const us = ms * 1000;
    return `${decimal(us, threeDigits(us), locale)} µs`;
  }
  if (ms < 999.5) {
    return `${decimal(ms, threeDigits(ms), locale)} ms`;
  }
  const seconds = ms / 1000;
  if (seconds < 59.95) {
    return `${decimal(seconds, seconds < 10 ? 2 : 1, locale)} s`;
  }
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 3600) {
    return `${Math.floor(totalSeconds / 60)} min ${totalSeconds % 60} s`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  return `${Math.floor(totalMinutes / 60)} h ${totalMinutes % 60} min`;
}

/** 12.345 → "12.3 %"; tiny but non-zero shares read "<0.1 %" rather than a misleading "0.0 %". */
export function formatPercent(value: number | null, locale?: string): string {
  if (value === null || !Number.isFinite(value)) {
    return NONE;
  }
  if (value > 0 && value < 0.1) {
    return '<0.1 %';
  }
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)} %`;
}

/** 9 → "9 calls/s", 3.33 → "3.3 calls/s": compares intervals of different lengths fairly. */
export function formatRate(perSecond: number, locale?: string): string {
  return Number.isFinite(perSecond) ? `${decimal(perSecond, perSecond < 10 ? 1 : 0, locale)} calls/s` : NONE;
}

/** 12 → "12 s ago", 250 → "4 min ago". Rounded down: "59 s ago" is still under a minute. */
export function formatAgo(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) {
    return 'just now';
  }
  if (seconds < 60) {
    return `${Math.floor(seconds)} s ago`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ago`;
  }
  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)} h ago`;
  }
  return `${Math.floor(seconds / 86_400)} d ago`;
}

/** Epoch ms as a short local "18:32", for chart axis ticks. */
export function formatHourMinute(epochMs: number, locale?: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(
    epochMs,
  );
}

/** An ISO timestamp as local wall-clock time with the zone, e.g. "18:32:05 CET". */
export function formatLocalTime(iso: string, locale?: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return NONE;
  }
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
    timeZone,
  }).format(date);
}

/** A piece of a formatted value: the number itself, or the unit/words around it. */
export type ValuePart = { text: string; unit: boolean };

/**
 * Splits a formatted value into numbers and units, so a big number can show its units smaller and muted:
 * "9 min 29 s" → 9 · " min " · 29 · " s". Digit groups with separators ("1,040", "35.5", "1 040") stay whole.
 */
export function splitUnits(text: string): ValuePart[] {
  const parts: ValuePart[] = [];
  let last = 0;
  for (const match of text.matchAll(/\d(?:[\d.,  ]*\d)?/g)) {
    if (match.index > last) {
      parts.push({ text: text.slice(last, match.index), unit: true });
    }
    parts.push({ text: match[0], unit: false });
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    parts.push({ text: text.slice(last), unit: true });
  }
  return parts;
}
