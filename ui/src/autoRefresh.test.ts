import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refreshOnEnable } from './autoRefresh.ts';

// Switching auto-refresh ON means "I want fresh data": waiting 15 s for the first tick would look broken.
test('turning auto-refresh on refreshes at once', () => {
  assert.equal(refreshOnEnable(false, true, false), true);
});

// On page load (already on) the first load is running anyway; turning it off, or staying off, needs nothing.
test('no extra refresh on page load, when turning it off, or while it stays the same', () => {
  assert.equal(refreshOnEnable(true, true, false), false);
  assert.equal(refreshOnEnable(true, false, false), false);
  assert.equal(refreshOnEnable(false, false, false), false);
});

// A hidden tab makes no requests; it refreshes when it becomes visible again (useAutoRefresh handles that).
test('no refresh while the tab is hidden, even when turned on', () => {
  assert.equal(refreshOnEnable(false, true, true), false);
});
