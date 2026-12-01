import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_WINDOW, parseWindow, windowLabel, withWindow } from './timeWindow.ts';

// The middle window is the default: wide enough to be stable, short enough to show a fresh problem.
test('the default window is 15 minutes', () => {
  assert.equal(DEFAULT_WINDOW, 15);
  assert.equal(parseWindow(''), 15);
  assert.equal(parseWindow('?other=1'), 15);
});

test('a shared link with ?window=5|15|60 opens that window', () => {
  assert.equal(parseWindow('?window=5'), 5);
  assert.equal(parseWindow('?window=15'), 15);
  assert.equal(parseWindow('?other=1&window=60'), 60);
});

// The database refuses anything else; the UI must not even try, so a hand-edited link falls back to 15.
test('anything that is not exactly 5, 15 or 60 falls back to 15', () => {
  for (const raw of ['7', '0', '-5', '1440', 'abc', '', '015', '15.0', ' 15', '60min']) {
    assert.equal(parseWindow(`?window=${encodeURIComponent(raw)}`), 15, `window=${raw}`);
  }
});

// replaceState gets a search string that keeps every other parameter of the page's URL.
test('withWindow sets or replaces the window parameter and keeps the others', () => {
  assert.equal(withWindow('', 60), '?window=60');
  assert.equal(withWindow('?window=5', 15), '?window=15');
  assert.equal(withWindow('?a=1&window=5&b=2', 60), '?a=1&window=60&b=2');
});

test('windowLabel is what the titles and empty states say', () => {
  assert.equal(windowLabel(5), 'last 5 minutes');
  assert.equal(windowLabel(60), 'last 60 minutes');
});
