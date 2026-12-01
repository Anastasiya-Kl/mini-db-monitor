import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectorHealth, dbNowMs, secondsSince, staleAfterSeconds, statusTitle } from './health.ts';
import type { CollectorStatus } from './types.ts';

function status(overrides: Partial<CollectorStatus>): CollectorStatus {
  return {
    last_poll_at: '2026-11-30T18:32:00Z',
    seconds_since_last_poll: 10,
    last_poll_was_baseline: false,
    last_poll_intervals: 11,
    stats_reset: '2026-11-30T17:00:00Z',
    last_global_reset_at: null,
    poll_interval_seconds: null, // a poll written before 006: the default 15 s is assumed
    ...overrides,
  };
}

// "Down" = three missed polls of the collector's own interval, never sooner than 60 s.
test('staleAfterSeconds: 3 x the poll interval, at least 60 s, 15 s assumed when unknown', () => {
  assert.equal(staleAfterSeconds(null), 60); // 3 x 15 = 45, raised to the 60 s minimum
  assert.equal(staleAfterSeconds(15), 60);
  assert.equal(staleAfterSeconds(30), 90);
  assert.equal(staleAfterSeconds(60), 180);
});

// A collector configured with POLL_INTERVAL_SECONDS=60: 120 s since its last poll is one missed poll, not "down".
test('a long poll interval moves the "down" threshold with it', () => {
  const slow = (age: number) => collectorHealth(status({ seconds_since_last_poll: age, poll_interval_seconds: 60 }), 0);
  assert.equal(slow(120).kind, 'ok');
  assert.equal(slow(180).kind, 'ok');
  assert.equal(slow(181).kind, 'down');
  const health = slow(120);
  assert.equal(health.kind === 'ok' ? health.pollIntervalSeconds : -1, 60);
});

// Before the status has loaded we know nothing, so neither "down" nor "ok" may be claimed.
test('no status row yet is unknown', () => {
  assert.deepEqual(collectorHealth(undefined, 0), { kind: 'unknown' });
});

// The view returns one all-null row before the first poll: that is "never polled", not "down".
test('a status row without a poll means the collector never polled', () => {
  assert.equal(collectorHealth(status({ last_poll_at: null, seconds_since_last_poll: null }), 0).kind, 'never');
});

// The age keeps growing in the browser after the answer arrived; 50 s at load + 11 s later is past the 60 s limit.
test('the age is the DB age plus the time elapsed since the answer', () => {
  const health = collectorHealth(status({ seconds_since_last_poll: 50 }), 11);
  assert.equal(health.kind, 'down');
  assert.equal(health.kind === 'down' ? health.ageSeconds : -1, 61);
});

// A tab hidden for 5 min stops asking, so on return the last answer is 300 s old. That is no evidence either way:
// "outdated" with the answer's own age ("Status as of 5 min ago"), never "down", and never "unknown" (the skeleton).
test('an old status answer is outdated, not down and not unknown', () => {
  assert.deepEqual(collectorHealth(status({ seconds_since_last_poll: 10 }), 300), {
    kind: 'outdated',
    answerAgeSeconds: 300,
  });
  assert.equal(collectorHealth(status({ seconds_since_last_poll: 10 }), 46).kind, 'outdated');
  assert.equal(collectorHealth(status({ seconds_since_last_poll: 10 }), 45).kind, 'ok');
  // Even a "never polled" answer is only believed while it is fresh.
  assert.equal(collectorHealth(status({ last_poll_at: null, seconds_since_last_poll: null }), 120).kind, 'outdated');
  assert.equal(statusTitle({ kind: 'outdated', answerAgeSeconds: 300 }), 'Mini DB Monitor');
});

// One clock for the whole screen: the age comes from the shared "now", and an answer that landed after the last
// tick counts as 0 s old, not negative.
test('secondsSince uses the given clock value and is never negative', () => {
  assert.equal(secondsSince(1_000, 4_000), 3);
  assert.equal(secondsSince(5_000, 4_000), 0);
  assert.equal(secondsSince(undefined, 4_000), 0);
});

test('60 s or less is still ok; the baseline flag and the default interval are passed on', () => {
  const health = collectorHealth(status({ seconds_since_last_poll: 60, last_poll_was_baseline: true }), 0);
  assert.equal(health.kind, 'ok');
  assert.equal(health.kind === 'ok' && health.baselineOnly, true);
  assert.equal(health.kind === 'ok' ? health.pollIntervalSeconds : -1, 15);
});

// "Now" on the DB clock = last poll time + its age: 18:32:00 + 10 s + 5 s elapsed = 18:32:15.
test('dbNowMs estimates the database clock without using the browser clock', () => {
  assert.equal(dbNowMs(status({}), 5), Date.parse('2026-11-30T18:32:15Z'));
  assert.equal(dbNowMs(status({ last_poll_at: null, seconds_since_last_poll: null }), 5), undefined);
  assert.equal(dbNowMs(undefined, 5), undefined);
});

// The browser tab is what an on-call engineer sees when the page is in the background: problems lead the title.
test('statusTitle puts a problem first in the tab title and stays plain when running', () => {
  const polled = { lastPollAt: '2026-11-30T18:32:00Z', baselineOnly: false, pollIntervalSeconds: 15 };
  assert.equal(statusTitle({ kind: 'down', ageSeconds: 200, ...polled }), '● Down · Mini DB Monitor');
  assert.equal(statusTitle({ kind: 'never' }), '○ Never polled · Mini DB Monitor');
  assert.equal(statusTitle({ kind: 'ok', ageSeconds: 6, ...polled }), 'Mini DB Monitor');
  assert.equal(statusTitle({ kind: 'unknown' }), 'Mini DB Monitor');
});
