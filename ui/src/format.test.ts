// Run with `npm test`: Node's built-in test runner, which strips the TypeScript types itself (Node ≥ 22.18 / 23.6),
// so no test framework is needed. A fixed locale and time zone keep the output the same on every machine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatAgo,
  formatCount,
  formatDuration,
  formatHourMinute,
  formatLocalTime,
  formatPercent,
  formatRate,
  splitUnits,
} from './format.ts';

const EN = 'en-US';

test('counts get thousands separators', () => {
  assert.equal(formatCount(2415, EN), '2,415');
  assert.equal(formatCount(1234567, EN), '1,234,567');
  assert.equal(formatCount(0, EN), '0');
});

test('durations below 1 ms are microseconds, with three significant digits', () => {
  assert.equal(formatDuration(0.0015, EN), '1.5 µs'); // not "0.0015 ms"
  assert.equal(formatDuration(0.04567, EN), '45.7 µs');
  assert.equal(formatDuration(0.612, EN), '612 µs'); // the PK lookup must not read "1 ms" or "0 ms"
  assert.equal(formatDuration(0, EN), '0 ms');
});

test('durations below 1 s are milliseconds, with more digits the smaller they are', () => {
  assert.equal(formatDuration(3.3, EN), '3.3 ms');
  assert.equal(formatDuration(45.67, EN), '45.7 ms');
  assert.equal(formatDuration(198.4, EN), '198 ms'); // from 100 ms on, decimals are noise
  assert.equal(formatDuration(320, EN), '320 ms');
});

test('durations from 1 s are seconds, then minutes and hours', () => {
  assert.equal(formatDuration(5300, EN), '5.3 s');
  assert.equal(formatDuration(12_345, EN), '12.3 s');
  assert.equal(formatDuration(124_900, EN), '2 min 5 s'); // the outage interval of the restart test
  assert.equal(formatDuration(3_900_000, EN), '1 h 5 min');
});

test('unit boundaries never show "1,000 µs", "1,000 ms" or "60.0 s"', () => {
  assert.equal(formatDuration(0.9994, EN), '999 µs');
  assert.equal(formatDuration(0.9996, EN), '1 ms');
  assert.equal(formatDuration(999.4, EN), '999 ms');
  assert.equal(formatDuration(999.6, EN), '1 s');
  assert.equal(formatDuration(59_940, EN), '59.9 s');
  assert.equal(formatDuration(59_960, EN), '1 min 0 s');
});

test('impossible durations show a dash instead of a misleading number', () => {
  assert.equal(formatDuration(Number.NaN, EN), '–');
  assert.equal(formatDuration(-1, EN), '–');
});

test('percentages: one decimal, tiny shares are "<0.1 %", null is a dash', () => {
  assert.equal(formatPercent(12.345, EN), '12.3 %');
  assert.equal(formatPercent(0, EN), '0.0 %');
  assert.equal(formatPercent(0.04, EN), '<0.1 %');
  assert.equal(formatPercent(null, EN), '–');
});

test('rates have one decimal below 10/s and none above', () => {
  assert.equal(formatRate(9, EN), '9 calls/s');
  assert.equal(formatRate(3.33, EN), '3.3 calls/s');
  assert.equal(formatRate(1234.5, EN), '1,235 calls/s');
});

test('relative times round down', () => {
  assert.equal(formatAgo(0.4), 'just now');
  assert.equal(formatAgo(12.9), '12 s ago');
  assert.equal(formatAgo(59.9), '59 s ago');
  assert.equal(formatAgo(250), '4 min ago');
  assert.equal(formatAgo(7200), '2 h ago');
});

test('local time shows a 24-hour clock and the time zone', () => {
  assert.equal(formatLocalTime('2026-11-30T18:32:05Z', EN, 'UTC'), '18:32:05 UTC');
  assert.equal(formatLocalTime('not a date', EN, 'UTC'), '–');
});

test('axis ticks are a short 24-hour HH:MM', () => {
  assert.equal(formatHourMinute(Date.parse('2026-11-30T08:05:59Z'), EN, 'UTC'), '08:05');
});

// Big numbers show their units smaller and muted: the split keeps every number whole, with its separators.
test('splitUnits separates numbers from units and keeps digit groups whole', () => {
  assert.deepEqual(splitUnits('9 min 29 s'), [
    { text: '9', unit: false },
    { text: ' min ', unit: true },
    { text: '29', unit: false },
    { text: ' s', unit: true },
  ]);
  assert.deepEqual(splitUnits('5,216'), [{ text: '5,216', unit: false }]);
  assert.deepEqual(splitUnits('35.5 %'), [
    { text: '35.5', unit: false },
    { text: ' %', unit: true },
  ]);
  assert.deepEqual(splitUnits('–'), [{ text: '–', unit: true }]);
});
