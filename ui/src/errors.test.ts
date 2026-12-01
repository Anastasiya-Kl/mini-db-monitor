import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeError, NETWORK_ERROR_TITLE } from './errors.ts';

// Offline, DNS failure, blocked request: no HTTP answer at all. Every browser words it differently.
test('fetch failures get the human network line, with the raw text kept as detail', () => {
  for (const message of [
    'TypeError: Failed to fetch',
    'TypeError: Load failed',
    'TypeError: NetworkError when attempting to fetch resource.',
  ]) {
    assert.deepEqual(describeError({ message, code: '' }), { title: NETWORK_ERROR_TITLE, detail: message });
  }
});

// Our 10 s client timeout (AbortSignal.timeout) and an aborted request are network problems too.
test('timeouts and aborts are network errors', () => {
  assert.equal(describeError({ message: 'TimeoutError: signal timed out' }).title, NETWORK_ERROR_TITLE);
  assert.equal(describeError({ message: 'AbortError: The user aborted a request.' }).title, NETWORK_ERROR_TITLE);
});

// A real answer from PostgREST: the raw message and code are the most useful text; no invented title.
test('API errors keep their raw message and code, without a human line', () => {
  assert.deepEqual(describeError({ message: 'permission denied for view collector_status', code: '42501' }), {
    title: null,
    detail: 'permission denied for view collector_status (code 42501)',
  });
  // A message that merely mentions a TypeError somewhere is not a fetch failure.
  assert.equal(describeError({ message: 'column "TypeError: x" does not exist' }).title, null);
});
