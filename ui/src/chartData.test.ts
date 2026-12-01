import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chartDomain,
  chartSummary,
  fillGaps,
  HOUR_MS,
  hasCalls,
  intervalNote,
  latencyAxis,
  peakLabel,
  peakLabelPosition,
  peakMean,
  plotPoints,
  resetLabelPosition,
  resetTimes,
  timeTicks,
  typicalIntervalSeconds,
} from './chartData.ts';
import type { PollTime, StatementInterval } from './types.ts';

// Polls every 15 s from 18:00:00; times are ISO strings like the API sends.
const T0 = Date.parse('2026-11-30T18:00:00Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const ms = (seconds: number) => T0 + seconds * 1000;

function poll(seconds: number, extra: Partial<PollTime> = {}): PollTime {
  return { polled_at: at(seconds), is_baseline: false, global_reset: false, ...extra };
}

function interval(startSeconds: number, endSeconds: number, calls: number, totalMs: number): StatementInterval {
  return {
    statement_id: 7,
    interval_start: at(startSeconds),
    interval_end: at(endSeconds),
    duration_seconds: endSeconds - startSeconds,
    calls,
    total_exec_time_ms: totalMs,
    mean_exec_time_ms: totalMs / calls,
  };
}

// Every stored interval becomes one point at its end, with its own duration and rate for the tooltip.
test('a normal series: one point per interval, at interval_end', () => {
  const points = fillGaps([interval(0, 15, 30, 60), interval(15, 30, 15, 45)], [poll(0), poll(15), poll(30)]);

  assert.deepEqual(points.slice(1), [
    { t: ms(15), startT: ms(0), durationSeconds: 15, calls: 30, meanMs: 2, callsPerSecond: 2 },
    { t: ms(30), startT: ms(15), durationSeconds: 15, calls: 15, meanMs: 3, callsPerSecond: 1 },
  ]);
});

// Zero-call intervals are not stored, so a poll without a row for this statement means it was idle: 0 calls, and
// NO mean (null), so the line breaks there instead of inventing a value.
test('an idle poll is filled with 0 calls and a null mean', () => {
  const points = fillGaps([interval(0, 15, 30, 60), interval(30, 45, 15, 45)], [poll(0), poll(15), poll(30), poll(45)]);

  assert.deepEqual(points[2], {
    t: ms(30),
    startT: ms(15),
    durationSeconds: 15,
    calls: 0,
    meanMs: null,
    callsPerSecond: 0,
  });
});

// Before the statement first ran, it really had 0 calls in those intervals, so the bars are 0, not missing.
test('polls before the statement first appeared are 0 calls', () => {
  const points = fillGaps([interval(30, 45, 4, 8)], [poll(0), poll(15), poll(30), poll(45)]);

  assert.deepEqual(
    points.map((p) => [p.calls, p.meanMs]),
    [
      [0, null],
      [0, null],
      [0, null],
      [4, 2],
    ],
  );
});

// After a collector outage there is ONE long interval: one bar at its end, with the full duration, so the tooltip
// can say "2 min 5 s, 9 calls/s" and a tall bar is read as a long interval, not a spike. Nothing is invented inside
// the gap.
test('a long post-outage interval stays one point with its real duration and rate', () => {
  const points = fillGaps([interval(15, 140, 1125, 675)], [poll(0), poll(15), poll(140)]);

  assert.equal(points.length, 3);
  assert.deepEqual(points[2], {
    t: ms(140),
    startT: ms(15),
    durationSeconds: 125,
    calls: 1125,
    meanMs: 0.6,
    callsPerSecond: 9, // the same rate as normal 15 s intervals with 135 calls: no spike
  });
});

// The baseline poll measured nothing (it only records the starting counters): unknown, not zero.
test('the baseline poll is not measured: null calls, not 0', () => {
  const points = fillGaps([], [poll(0, { is_baseline: true }), poll(15)]);

  assert.equal(points[0]?.calls, null);
  assert.equal(points[1]?.calls, 0);
});

// The two requests run a moment apart; an interval whose poll isn't in the poll list must still be drawn.
test('an interval whose poll is missing from the poll list is still included, in time order', () => {
  const points = fillGaps([interval(15, 30, 3, 3)], [poll(0), poll(15)]);

  assert.deepEqual(
    points.map((p) => p.t),
    [ms(0), ms(15), ms(30)],
  );
  assert.equal(points[2]?.calls, 3);
});

test('an empty result gives no points, and no calls means nothing to chart', () => {
  assert.deepEqual(fillGaps([], []), []);
  assert.equal(hasCalls(fillGaps([], [poll(0), poll(15)])), false);
  assert.equal(hasCalls(fillGaps([interval(0, 15, 1, 1)], [poll(0), poll(15)])), true);
});

test('resetTimes lists the polls that saw a global reset', () => {
  assert.deepEqual(resetTimes([poll(0), poll(15, { global_reset: true }), poll(30)]), [ms(15)]);
});

// The text alternative for the chart: the trend (first → latest mean), the worst point and the busiest rate.
test('chartSummary describes the trend, the peak and the busiest interval in words', () => {
  const points = fillGaps(
    [interval(0, 15, 30, 60), interval(15, 30, 15, 2700), interval(30, 45, 45, 90)],
    [poll(0), poll(15), poll(30), poll(45)],
  );

  assert.equal(
    chartSummary(points, 'en-US', 'UTC'),
    'Mean latency 2 ms → 2 ms (first → latest interval with calls), highest 180 ms at 18:00:30 UTC. ' +
      '90 calls in the last hour, busiest 3 calls/s at 18:00:45 UTC.',
  );
  assert.equal(chartSummary([], 'en-US', 'UTC'), 'No calls in the last hour.');
});

// Axis ticks on round local times: every 10 minutes inside the hour, never at odd times like 18:03:20.
test('timeTicks: round 10-minute ticks inside the window (UTC)', () => {
  const start = Date.parse('2026-11-30T18:03:20Z');
  const end = Date.parse('2026-11-30T19:03:20Z');
  assert.deepEqual(
    timeTicks(start, end, 10, 0).map((t) => new Date(t).toISOString().slice(11, 16)),
    ['18:10', '18:20', '18:30', '18:40', '18:50', '19:00'],
  );
});

// "Round" means round on the reader's clock. With a UTC+5:45 offset, local :00/:10/… are UTC :05/:15/….
test('timeTicks rounds in local time, given the UTC offset in minutes', () => {
  const start = Date.parse('2026-11-30T18:03:20Z');
  const end = Date.parse('2026-11-30T18:30:00Z');
  assert.deepEqual(
    timeTicks(start, end, 10, 345).map((t) => new Date(t).toISOString().slice(11, 16)),
    ['18:05', '18:15', '18:25'],
  );
});

// Several idle polls in a row: calls stay at 0 (the area touches the axis) and the mean stays null for EACH of
// them, so the line has a real gap; the next interval with calls has its own mean (nothing is interpolated).
test('a run of idle polls gives 0 calls and a null mean for every one of them', () => {
  const points = fillGaps(
    [interval(0, 15, 30, 60), interval(45, 60, 10, 50)],
    [poll(0), poll(15), poll(30), poll(45), poll(60)],
  );

  assert.deepEqual(
    points.map((p) => [p.calls, p.meanMs]),
    [
      [0, null], // first poll in the window: before the statement's first interval
      [30, 2],
      [0, null], // idle
      [0, null], // idle
      [10, 5],
    ],
  );
});

// The highlighted peak dot: the worst mean in the hour and when its interval ended.
test('peakMean finds the highest mean and its time; peakLabel says it in a few words', () => {
  const points = fillGaps(
    [interval(0, 15, 30, 60), interval(15, 30, 15, 4515), interval(30, 45, 45, 90)],
    [poll(0), poll(15), poll(30), poll(45)],
  );

  const peak = peakMean(points);
  assert.equal(peak?.meanMs, 301);
  assert.equal(peak?.t, ms(30));
  assert.equal(peak === null ? null : peakLabel(peak, 'en-US', 'UTC'), 'Peak 301 ms · 18:00');
});

// A zero-call interval has no mean. Even a (corrupt) point with calls 0 and a mean must never become the peak.
test('peakMean ignores zero-call and unmeasured intervals', () => {
  const idle = { t: ms(15), startT: ms(0), durationSeconds: 15, calls: 0, meanMs: 9999, callsPerSecond: 0 };
  const baseline = { t: ms(0), startT: null, durationSeconds: null, calls: null, meanMs: 8888, callsPerSecond: null };
  const real = { t: ms(30), startT: ms(15), durationSeconds: 15, calls: 3, meanMs: 5, callsPerSecond: 0.2 };

  assert.equal(peakMean([baseline, idle, real])?.meanMs, 5);
  assert.equal(peakMean([idle]), null);
});

test('an empty series, or one without calls, has no peak', () => {
  assert.equal(peakMean([]), null);
  assert.equal(peakMean(fillGaps([], [poll(0), poll(15)])), null);
});

// Bars are centred on x, so x is the interval's middle: the bar then covers exactly its own interval. Idle
// intervals stay in (0 calls, null mean: no bar, a gap in the line); points with an unknown start are left out.
test('plotPoints: one point per interval at its middle; idle intervals stay as 0 calls with no mean', () => {
  const plotted = plotPoints(fillGaps([interval(0, 15, 30, 60)], [poll(0), poll(15), poll(30)]));

  assert.deepEqual(
    plotted.map((p) => [p.x, p.calls, p.meanMs]),
    [
      [ms(7.5), 30, 2],
      [ms(22.5), 0, null], // idle: measured, no calls
    ],
  );
  // The first poll of the hour (no known start) and the baseline (not measured) have nothing to draw.
  assert.deepEqual(plotPoints(fillGaps([], [poll(0, { is_baseline: true }), poll(15)])).length, 1);
});

// The subtitle's "per poll interval (15 s)" comes from the data: the median, so one outage interval doesn't move it.
test('typicalIntervalSeconds is the median interval length in whole seconds', () => {
  const points = fillGaps(
    [interval(0, 15.2, 1, 1), interval(15.2, 30.5, 1, 1), interval(30.5, 155.5, 1, 1), interval(155.5, 170.8, 1, 1)],
    [poll(0), poll(15.2), poll(30.5), poll(155.5), poll(170.8)],
  );
  assert.equal(typicalIntervalSeconds(points), 15);
  assert.equal(typicalIntervalSeconds([]), null);
});

// Always the full hour: quiet periods show as empty time. Before the status loads, the newest poll is "now".
test('chartDomain is the last 60 minutes, ending at the DB now or else the newest poll', () => {
  const points = fillGaps([], [poll(0), poll(15)]);
  assert.deepEqual(chartDomain(ms(20), points), [ms(20) - HOUR_MS, ms(20)]);
  assert.deepEqual(chartDomain(undefined, points), [ms(15) - HOUR_MS, ms(15)]);
  assert.equal(chartDomain(undefined, []), undefined);
});

// Long intervals, typical 16 s: up to 1.5× is normal; up to 2× a slow poll; beyond one extra period, no polling.
test('intervalNote: normal, slow poll, and not polling, with both boundaries', () => {
  assert.equal(intervalNote(16, 16, 'en-US'), null);
  assert.equal(intervalNote(24, 16, 'en-US'), null); // exactly 1.5×: still normal
  assert.equal(intervalNote(24.5, 16, 'en-US'), 'Longer than usual (24.5 s): the poll itself ran slowly');
  assert.equal(intervalNote(32, 16, 'en-US'), 'Longer than usual (32 s): the poll itself ran slowly'); // exactly 2×
  assert.equal(intervalNote(32.5, 16, 'en-US'), 'Collector was not polling (stopped or restarted)');
  assert.equal(intervalNote(125, 16, 'en-US'), 'Collector was not polling (stopped or restarted)'); // the restart test
});

test('intervalNote says nothing without a known duration or typical interval', () => {
  assert.equal(intervalNote(null, 16), null);
  assert.equal(intervalNote(125, null), null);
});

// Latency axis: nice ticks in ONE unit, the axis ending on a tick, every label with the step's precision.
// Labels join number and unit with a no-break space; the helper turns it into a plain space for readable tests.
const labels = (axis: ReturnType<typeof latencyAxis>) =>
  axis.ticks.map((tick) => axis.format(tick).replace(' ', ' '));

// Recharts wraps tick text at ordinary spaces; a no-break space keeps "1.5 µs" on one line.
test('latencyAxis: number and unit are joined by a no-break space', () => {
  const axis = latencyAxis(0.0015, 'en-US');
  assert.ok(axis.ticks.every((tick) => /^\S+ µs$/.test(axis.format(tick))));
});

// Sub-millisecond means: microseconds, with nice steps (not "0.0015 ms", which wrapped onto two lines).
test('latencyAxis: means below 1 ms are labelled in microseconds', () => {
  const axis = latencyAxis(0.0045, 'en-US');
  assert.deepEqual(labels(axis), ['0 µs', '2 µs', '4 µs', '6 µs']);
  assert.equal(axis.max, 0.006);
  assert.deepEqual(labels(latencyAxis(0.0015, 'en-US')), ['0.0 µs', '0.5 µs', '1.0 µs', '1.5 µs', '2.0 µs']);
  assert.deepEqual(labels(latencyAxis(0.5, 'en-US')), ['0 µs', '200 µs', '400 µs', '600 µs']);
});

// The unit follows the axis TOP: an axis ending at 1 ms is in ms, one ending at 1,000 ms is in s.
test('latencyAxis: the top label never reads "1,000 µs" or "1,000 ms"', () => {
  assert.deepEqual(labels(latencyAxis(0.8, 'en-US')), ['0.00 ms', '0.25 ms', '0.50 ms', '0.75 ms', '1.00 ms']);
  assert.deepEqual(labels(latencyAxis(800, 'en-US')), ['0.00 s', '0.25 s', '0.50 s', '0.75 s', '1.00 s']);
});

// 72 px axis, 15 px tick font: 7 characters fit beside the tick mark. Checked for means from 0.1 µs to ~1,000 s
// (a mean of hours would read "10,000 s": longer, but still on one line).
test('latencyAxis: labels stay short at every magnitude', () => {
  for (let exponent = -4; exponent <= 5; exponent++) {
    for (const mantissa of [1, 1.3, 2, 2.6, 4, 5, 7.5, 9.9]) {
      for (const label of labels(latencyAxis(mantissa * 10 ** exponent, 'en-US'))) {
        assert.ok(label.length <= 7, `${label} (max ${mantissa}e${exponent} ms)`);
      }
    }
  }
});

// Seconds: one unit for every label, and the axis ends on a tick (no label at a padded value like 55.8 s).
test('latencyAxis: seconds in one unit, and the top label is a tick', () => {
  const axis = latencyAxis(45_000, 'en-US');
  assert.deepEqual(labels(axis), ['0 s', '20 s', '40 s', '60 s']);
  assert.deepEqual(axis.ticks, [0, 20_000, 40_000, 60_000]);
  assert.equal(axis.max, 60_000);
});

// A peak exactly on a tick still gets headroom above it for its label.
test('latencyAxis: a peak right at a tick keeps room above it', () => {
  const axis = latencyAxis(40_000, 'en-US');
  assert.ok(axis.ticks.includes(40_000));
  assert.ok(axis.max >= 40_000 * 1.2);
});

// Just under 1 s the headroom crosses into seconds: the whole axis switches, with the step's one decimal.
test('latencyAxis: the unit is chosen once for the whole axis', () => {
  assert.deepEqual(labels(latencyAxis(900, 'en-US')), ['0.0 s', '0.5 s', '1.0 s', '1.5 s']);
  assert.deepEqual(labels(latencyAxis(500, 'en-US')), ['0 ms', '200 ms', '400 ms', '600 ms']);
  assert.deepEqual(labels(latencyAxis(0, 'en-US')), ['0 ms', '1 ms']);
});

test('peakLabelPosition keeps the label inside the plot near the edges', () => {
  const domain = [0, 1000] as const;
  assert.equal(peakLabelPosition(50, domain), 'right');
  assert.equal(peakLabelPosition(500, domain), 'top');
  assert.equal(peakLabelPosition(950, domain), 'left');
});

// A reset near the end of the hour: the label goes LEFT of its line instead of running off the plot.
test('resetLabelPosition puts the label left of the line near the right edge', () => {
  const domain = [0, 1000] as const;
  assert.equal(resetLabelPosition(50, domain), 'insideTopLeft');
  assert.equal(resetLabelPosition(500, domain), 'insideTopLeft');
  assert.equal(resetLabelPosition(950, domain), 'insideTopRight');
});
