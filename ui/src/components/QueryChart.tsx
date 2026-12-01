import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHART_HEIGHT_PX,
  intervalNote,
  latencyAxis,
  type PlotPoint,
  peakLabel,
  peakLabelPosition,
  peakMean,
  resetLabelPosition,
  timeTicks,
} from '../chartData';
import { formatCount, formatDuration, formatHourMinute, formatLocalTime } from '../format';

const TICK_MINUTES = 10;
/**
 * The axis titles' gap above the plot. The top tick's label is centred on the plot's top edge and reaches ~6 px
 * above it, so a 14 px gap keeps the titles clear of it; the chart's top margin holds the gap plus the title line.
 */
const AXIS_TITLE_OFFSET_PX = 14;
const AXIS_TITLE_FONT_PX = 11;

type Props = {
  /** One point per poll interval, at the interval's middle (plotPoints). */
  points: PlotPoint[];
  /** Polls that saw a global pg_stat_statements reset (epoch ms). */
  resets: number[];
  /** [start, end] of the last hour on the DB clock (chartDomain): always the full 60 minutes. */
  domain: [number, number];
  /** The chart in words (chartSummary): the caption for screen readers, the accessible version of the chart. */
  summary: string;
  /** The typical poll interval in seconds (typicalIntervalSeconds); the tooltip flags intervals much longer. */
  intervalSeconds: number | null;
};

/**
 * Calls per poll interval (bars, right axis) and mean latency (line with a dot per interval, left axis) on a real
 * time axis covering the whole hour. Nothing is aggregated: one bar and one dot per interval.
 */
export function QueryChart({ points, resets, domain, summary, intervalSeconds }: Props) {
  // Ticks every 10 minutes on round local times (18:10, 18:20, …) instead of wherever the data happens to start.
  const [start, end] = domain;
  const ticks = timeTicks(start, end, TICK_MINUTES, -new Date(start).getTimezoneOffset());
  const peak = peakMean(points);
  const meanAxis = latencyAxis(peak?.meanMs ?? 0);

  return (
    <figure className="chart">
      {/* The SVG is hidden from screen readers; the caption below says the same in words.
          accessibilityLayer is off so nothing focusable sits inside aria-hidden. */}
      <div aria-hidden="true">
        <ResponsiveContainer width="100%" height={CHART_HEIGHT_PX}>
          {/* barCategoryGap 0.5 px on each side: a 1 px gap between neighbouring bars. On a numeric axis Recharts
              makes each bar as wide as the smallest gap between two points (one poll interval), so up to 240 bars
              read as a dense histogram. */}
          <ComposedChart
            data={points}
            // top: room for the axis titles above the plot (their gap plus one line)
            margin={{ top: AXIS_TITLE_OFFSET_PX + AXIS_TITLE_FONT_PX + 3, right: 8, bottom: 0, left: 8 }}
            barCategoryGap={0.5}
            accessibilityLayer={false}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
            <XAxis
              dataKey="x"
              type="number"
              scale="time"
              domain={domain}
              allowDataOverflow
              ticks={ticks}
              tickFormatter={(t: number) => formatHourMinute(t)}
              stroke="var(--muted)"
            />
            {/* Nice ticks in one unit (latencyAxis); the axis ends on its top tick, which leaves ≥ 20 % headroom
                above the worst mean for the peak label. interval 0: Recharts must not drop any of these ticks.
                The labels never wrap (no-break space) and stay ≤ 7 characters, which fits the 72 px width. */}
            <YAxis
              yAxisId="mean"
              orientation="left"
              width={72}
              domain={[0, meanAxis.max]}
              ticks={meanAxis.ticks}
              interval={0}
              tickFormatter={meanAxis.format}
              stroke="var(--accent)"
              // Axis titles above each axis: with two y axes, they say which series each one belongs to.
              label={{
                value: 'Mean latency',
                position: 'top',
                offset: AXIS_TITLE_OFFSET_PX,
                fill: 'var(--muted)',
                fontSize: AXIS_TITLE_FONT_PX,
              }}
            />
            <YAxis
              yAxisId="calls"
              orientation="right"
              width={56}
              allowDecimals={false}
              tickFormatter={(calls: number) => formatCount(calls)}
              stroke="var(--muted)"
              label={{
                value: 'Calls',
                position: 'top',
                offset: AXIS_TITLE_OFFSET_PX,
                fill: 'var(--muted)',
                fontSize: AXIS_TITLE_FONT_PX,
              }}
            />
            <Tooltip
              content={(props: TooltipContentProps) => <IntervalTooltip {...props} intervalSeconds={intervalSeconds} />}
            />
            {/* No Recharts legend: QueryDetail draws an HTML legend in the chart card's heading. */}
            {/* Calls per interval, behind the line. An interval without calls is a 0 (no bar); maxBarSize only
                matters when there is a single point and Recharts has no gap to size the bar from. */}
            <Bar
              yAxisId="calls"
              dataKey="calls"
              name="Calls per interval (right)"
              fill="var(--bar)"
              maxBarSize={8}
              isAnimationActive={false}
            />
            <Line
              yAxisId="mean"
              dataKey="meanMs"
              name="Mean latency (left)"
              type="linear" // straight segments: a smoothed curve would show values that were never measured
              stroke="var(--accent)"
              strokeWidth={1.5}
              // A dot on every interval with a mean. Without dots an interval with no neighbours (calls before and
              // after it are 0) is a path with one point, which draws nothing: it would vanish from the chart.
              dot={{ r: 2, fill: 'var(--accent)', strokeWidth: 0 }}
              activeDot={{ r: 4 }}
              connectNulls={false} // no calls = no mean: the line breaks instead of inventing a value (never 0)
              isAnimationActive={false}
            />
            {peak ? (
              // The worst interval of the hour: a bigger dot in the danger colour, with its value and time.
              <ReferenceDot
                yAxisId="mean"
                x={peak.x}
                y={peak.meanMs}
                r={5}
                fill="var(--danger)"
                stroke="var(--surface)"
                strokeWidth={2}
                label={{
                  value: peakLabel(peak),
                  position: peakLabelPosition(peak.x, domain),
                  fill: 'var(--danger)',
                  fontSize: 12,
                  fontWeight: 600,
                  // A halo in the card colour (works in both themes): the stroke is painted FIRST, under the fill,
                  // so the red text stays readable over grey bars and grid lines.
                  stroke: 'var(--surface)',
                  strokeWidth: 4,
                  strokeLinejoin: 'round',
                  paintOrder: 'stroke',
                }}
              />
            ) : null}
            {resets.map((t) => (
              <ReferenceLine
                key={t}
                x={t}
                yAxisId="calls"
                stroke="var(--danger)"
                strokeDasharray="4 3"
                // Right of the line; left of it near the right edge, so it is never cut off.
                label={{
                  value: 'counters reset',
                  position: resetLabelPosition(t, domain),
                  fill: 'var(--danger)',
                  fontSize: 12,
                }}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {/* Screen readers get the full summary in words (it includes the peak); the chart itself is aria-hidden. */}
      <figcaption className="visually-hidden">{summary}</figcaption>
    </figure>
  );
}

/**
 * The interval's time range, calls and mean; "No calls" for an idle interval. An interval much longer than usual
 * says so, because its bar holds the calls of that whole stretch.
 */
function IntervalTooltip({ active, payload, intervalSeconds }: TooltipContentProps & { intervalSeconds: number | null }) {
  const point = active ? (payload?.[0]?.payload as PlotPoint | undefined) : undefined;
  if (!point) {
    return null;
  }
  const range = `${formatHourMinuteSecond(point.startT)} – ${formatLocalTime(new Date(point.t).toISOString())}`;
  const note = intervalNote(point.durationSeconds, intervalSeconds);
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{range}</div>
      {point.calls === null ? (
        <div>Not measured (the first, baseline poll)</div>
      ) : point.calls === 0 ? (
        <div>No calls</div>
      ) : (
        <>
          <div>Calls: {formatCount(point.calls)}</div>
          <div>Mean: {point.meanMs === null ? '—' : formatDuration(point.meanMs)}</div>
        </>
      )}
      {/* Two tiers: a slow poll, or the collector not polling at all (intervalNote). */}
      {note === null ? null : <div className="muted">{note}</div>}
    </div>
  );
}

function formatHourMinuteSecond(epochMs: number): string {
  // The end time carries the zone label; the start time doesn't need it twice.
  return formatLocalTime(new Date(epochMs).toISOString()).replace(/\s+\S+$/, '');
}
