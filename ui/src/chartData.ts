// Chart data shaping, pure and unit-tested (chartData.test.ts). `.ts` extensions on value imports so Node's test
// runner can load this file directly; Vite and tsc accept them too (allowImportingTsExtensions).
import { formatCount, formatDuration, formatHourMinute, formatLocalTime, formatRate } from './format.ts';
import type { PollTime, StatementInterval } from './types';

/** One poll interval of the series; `t` is the interval's END (epoch ms). PlotPoint adds where it is drawn. */
export type ChartPoint = {
  t: number;
  /** Start of the interval; null when unknown (the first poll in the window, or the baseline poll). */
  startT: number | null;
  durationSeconds: number | null;
  /** null = not measured (the baseline poll); 0 = measured, and the statement did not run. */
  calls: number | null;
  /** null whenever there were no calls: the line breaks instead of inventing a value. */
  meanMs: number | null;
  callsPerSecond: number | null;
};

/**
 * One point per poll of the last hour. Zero-call intervals are not stored, so a poll without an interval row for
 * this statement means "idle": 0 calls and a null mean. A long interval after a collector outage stays ONE point
 * at its end with its real duration (nothing is invented inside the gap). Intervals whose poll is missing from the
 * poll list (the two requests run a moment apart) are still included.
 */
export function fillGaps(intervals: readonly StatementInterval[], polls: readonly PollTime[]): ChartPoint[] {
  const intervalByEnd = new Map(intervals.map((i) => [Date.parse(i.interval_end), i]));
  const pollByTime = new Map(polls.map((p) => [Date.parse(p.polled_at), p]));
  const times = [...new Set([...pollByTime.keys(), ...intervalByEnd.keys()])].sort((a, b) => a - b);

  return times.map((t, index) => {
    const stored = intervalByEnd.get(t);
    if (stored) {
      return {
        t,
        startT: Date.parse(stored.interval_start),
        durationSeconds: stored.duration_seconds,
        calls: stored.calls,
        meanMs: stored.mean_exec_time_ms,
        callsPerSecond: stored.duration_seconds > 0 ? stored.calls / stored.duration_seconds : null,
      };
    }
    if (pollByTime.get(t)?.is_baseline) {
      // The baseline poll only recorded the starting counters: nothing was measured.
      return { t, startT: null, durationSeconds: null, calls: null, meanMs: null, callsPerSecond: null };
    }
    const previous = index > 0 ? times[index - 1] : undefined;
    const durationSeconds = previous === undefined ? null : (t - previous) / 1000;
    return {
      t,
      startT: previous ?? null,
      durationSeconds,
      calls: 0,
      meanMs: null,
      callsPerSecond: durationSeconds === null ? null : 0,
    };
  });
}

/** A point that can be drawn: its interval is known, and `x` is the interval's MIDDLE (epoch ms). */
export type PlotPoint = ChartPoint & { startT: number; x: number };

/**
 * One point per poll interval (never aggregated), at the interval's MIDDLE: a bar is centred on x and one interval
 * wide, so it covers exactly its own interval. Points with an unknown start (nothing to draw) are left out.
 */
export function plotPoints(points: readonly ChartPoint[]): PlotPoint[] {
  return points.flatMap((p) => (p.startT === null ? [] : [{ ...p, startT: p.startT, x: (p.startT + p.t) / 2 }]));
}

/**
 * The collector's poll interval as the data shows it: the median interval length, in whole seconds (a long
 * interval is an outlier the median ignores); about POLL_INTERVAL_SECONDS plus the poll's own time, since the
 * collector waits a fixed delay after each poll ends. null when no interval length is known.
 */
export function typicalIntervalSeconds(points: readonly ChartPoint[]): number | null {
  const durations = points.flatMap((p) => (p.durationSeconds === null ? [] : [p.durationSeconds])).sort((a, b) => a - b);
  const median = durations[Math.floor(durations.length / 2)];
  return median === undefined ? null : Math.round(median);
}

export const HOUR_MS = 60 * 60 * 1000;

/**
 * The chart's height, also reserved by QueryDetail while loading. Defined here, not in QueryChart, so importing it
 * doesn't pull Recharts into the main bundle.
 */
export const CHART_HEIGHT_PX = 240;

/**
 * The x domain: always the full last 60 minutes, ending at "now" on the DB clock (or at the newest poll before the
 * status has loaded). undefined only when there is nothing at all.
 */
export function chartDomain(dbNow: number | undefined, points: readonly ChartPoint[]): [number, number] | undefined {
  const end = dbNow ?? points.at(-1)?.t;
  return end === undefined ? undefined : [end - HOUR_MS, end];
}

/** True if the statement ran at all in the window (otherwise the chart shows its empty state). */
export function hasCalls(points: readonly ChartPoint[]): boolean {
  return points.some((p) => (p.calls ?? 0) > 0);
}

/**
 * X-axis ticks on round LOCAL times (e.g. every 10 minutes) between start and end, in epoch ms.
 * utcOffsetMinutes is the reader's offset east of UTC (the app passes -new Date(start).getTimezoneOffset());
 * a parameter so tests are deterministic. A DST switch inside the hour would shift ticks by the change; ignored.
 */
export function timeTicks(startMs: number, endMs: number, stepMinutes: number, utcOffsetMinutes: number): number[] {
  const stepMs = stepMinutes * 60_000;
  const offsetMs = utcOffsetMinutes * 60_000;
  const ticks: number[] = [];
  for (let t = Math.ceil((startMs + offsetMs) / stepMs) * stepMs - offsetMs; t <= endMs; t += stepMs) {
    ticks.push(t);
  }
  return ticks;
}

/** Times of the polls that saw a global pg_stat_statements reset, for reference lines. */
export function resetTimes(polls: readonly PollTime[]): number[] {
  return polls.filter((p) => p.global_reset).map((p) => Date.parse(p.polled_at));
}

type MeasuredPoint = ChartPoint & { calls: number; meanMs: number };

/**
 * The tooltip note for an interval longer than usual (null for a normal one): over 1.5 × the typical interval a
 * poll ran slowly; over 2 × (a whole extra period) the collector was not polling (stopped or restarted).
 */
export function intervalNote(durationSeconds: number | null, typicalSeconds: number | null, locale?: string): string | null {
  if (durationSeconds === null || typicalSeconds === null || durationSeconds <= typicalSeconds * 1.5) {
    return null;
  }
  return durationSeconds > typicalSeconds * 2
    ? 'Collector was not polling (stopped or restarted)'
    : `Longer than usual (${formatDuration(durationSeconds * 1000, locale)}): the poll itself ran slowly`;
}

export type LatencyAxis = {
  /** The axis top in ms: the last tick, so no label ever sits at a non-tick value. */
  max: number;
  /** Tick positions in ms: 0, step, 2·step, … */
  ticks: number[];
  /**
   * Formats a tick in the axis's ONE unit with the precision the step needs ("2 µs", "0.25 ms", "15 s"). Number and
   * unit are joined by a no-break space: Recharts wraps tick text at ordinary spaces only, so a label never wraps.
   */
  format: (ms: number) => string;
};

type AxisUnit = { name: string; fromMs: (ms: number) => number; toMs: (value: number) => number };
const SECONDS: AxisUnit = { name: 's', fromMs: (ms) => ms / 1000, toMs: (s) => s * 1000 };
const MILLISECONDS: AxisUnit = { name: 'ms', fromMs: (ms) => ms, toMs: (ms) => ms };
const MICROSECONDS: AxisUnit = { name: 'µs', fromMs: (ms) => ms * 1000, toMs: (us) => us / 1000 };

/** Steps of 1, 2, 2.5 or 5 times a power of ten (10 is the next magnitude's 1). */
const NICE_STEP_FACTORS = [1, 2, 2.5, 5, 10];
/** At most this many steps from 0 to the top: 3–5 labels on a 300 px axis. */
const MAX_TICK_STEPS = 4;
/** Room above the worst mean for the peak label. */
const PEAK_HEADROOM = 1.2;

/**
 * The latency axis: "nice" ticks in one unit. The step is the smallest nice step that reaches max × headroom in at
 * most 4 steps; it is chosen in ms and stays nice in every unit (they differ by powers of ten). The unit comes from
 * the axis top (µs below 1 ms, ms below 1 s, else s), so the top label never reads "1,000 µs" or "1,000 ms". Every
 * label gets exactly the decimals of the step in that unit (0.25 → 2, 2.5 → 1, 20 → 0). The axis ends ON a tick.
 */
export function latencyAxis(maxMs: number, locale?: string): LatencyAxis {
  const topMs = Math.max(maxMs, 0) * PEAK_HEADROOM;
  const stepMs = niceStep(topMs > 0 ? topMs / MAX_TICK_STEPS : 1);
  // The small tolerances keep a float like 3.0000000004 steps from adding a whole extra step (or switching unit).
  const steps = Math.max(1, Math.ceil(topMs / stepMs - 1e-9));
  const axisTopMs = steps * stepMs;
  const unit = axisTopMs >= 1000 * (1 - 1e-9) ? SECONDS : axisTopMs >= 1 - 1e-9 ? MILLISECONDS : MICROSECONDS;
  const step = unit.fromMs(stepMs);
  const decimals = decimalsOf(step);
  const ticksInUnit = Array.from({ length: steps + 1 }, (_, i) => Number((i * step).toFixed(decimals)));
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return {
    max: unit.toMs(ticksInUnit.at(-1) ?? 0),
    ticks: ticksInUnit.map(unit.toMs),
    format: (ms) => `${number.format(unit.fromMs(ms))} ${unit.name}`,
  };
}

function niceStep(raw: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const factor = NICE_STEP_FACTORS.find((f) => f * magnitude >= raw * (1 - 1e-9)) ?? 10;
  return factor * magnitude;
}

/** Decimals needed to write the step exactly: 20 → 0, 0.5 → 1, 2.5 → 1, 0.0025 → 4. */
function decimalsOf(step: number): number {
  for (let decimals = 0; decimals < 12; decimals++) {
    const scaled = step * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) {
      return decimals;
    }
  }
  return 12;
}

/** An interval that had calls, so its mean exists. A zero-call interval has no mean, never a mean of 0. */
function hasMean<P extends ChartPoint>(p: P): p is P & { calls: number; meanMs: number } {
  return p.calls !== null && p.calls > 0 && p.meanMs !== null;
}

/**
 * The interval with the highest mean (the first one on a tie), or null when no interval had calls. Zero-call and
 * unmeasured intervals are ignored. Generic, so the chart gets its PlotPoint back (with x) for the highlight.
 */
export function peakMean<P extends ChartPoint>(points: readonly P[]): (P & { meanMs: number }) | null {
  let peak: (P & { meanMs: number }) | null = null;
  for (const p of points) {
    if (hasMean(p) && (peak === null || p.meanMs > peak.meanMs)) {
      peak = p;
    }
  }
  return peak;
}

/** The label next to the highlighted peak dot, e.g. "Peak 9.80 s · 13:12" (the time is the interval's end). */
export function peakLabel(peak: { meanMs: number; t: number }, locale?: string, timeZone?: string): string {
  return `Peak ${formatDuration(peak.meanMs, locale)} · ${formatHourMinute(peak.t, locale, timeZone)}`;
}

/**
 * Where the peak label goes: above the dot, or beside it near an edge so it isn't cut off or drawn over an axis
 * (the label is ~130 px wide; 15 % of a ~900 px plot is about that).
 */
export function peakLabelPosition(x: number, [start, end]: readonly [number, number]): 'top' | 'left' | 'right' {
  const fraction = end > start ? (x - start) / (end - start) : 0.5;
  return fraction < 0.15 ? 'right' : fraction > 0.85 ? 'left' : 'top';
}

/**
 * Where "counters reset" goes: right of its line, or left of it near the right edge (the same 15 % rule as the
 * peak label), so a reset late in the hour isn't cut off at the plot's edge.
 */
export function resetLabelPosition(x: number, domain: readonly [number, number]): 'insideTopLeft' | 'insideTopRight' {
  return peakLabelPosition(x, domain) === 'left' ? 'insideTopRight' : 'insideTopLeft';
}

/**
 * The chart in words, for screen readers and for anyone who can't read the chart quickly: the latency trend
 * (first → latest interval with calls), the worst interval, and the busiest rate (per second, so a long interval
 * after an outage doesn't look like the busiest).
 */
export function chartSummary(points: readonly ChartPoint[], locale?: string, timeZone?: string): string {
  const measured = points.filter((p): p is MeasuredPoint => p.calls !== null && p.calls > 0 && p.meanMs !== null);
  const first = measured[0];
  const latest = measured.at(-1);
  if (first === undefined || latest === undefined) {
    return 'No calls in the last hour.';
  }
  const time = (t: number) => formatLocalTime(new Date(t).toISOString(), locale, timeZone);
  const peak = measured.reduce((worst, p) => (p.meanMs > worst.meanMs ? p : worst));
  const totalCalls = measured.reduce((sum, p) => sum + p.calls, 0);
  const busiest = measured.reduce<MeasuredPoint | undefined>(
    (best, p) => (p.callsPerSecond !== null && (best === undefined || p.callsPerSecond > (best.callsPerSecond ?? 0)) ? p : best),
    undefined,
  );

  const trend =
    `Mean latency ${formatDuration(first.meanMs, locale)} → ${formatDuration(latest.meanMs, locale)} ` +
    `(first → latest interval with calls), highest ${formatDuration(peak.meanMs, locale)} at ${time(peak.t)}.`;
  const volume = `${formatCount(totalCalls, locale)} calls in the last hour`;
  return busiest?.callsPerSecond != null
    ? `${trend} ${volume}, busiest ${formatRate(busiest.callsPerSecond, locale)} at ${time(busiest.t)}.`
    : `${trend} ${volume}.`;
}
