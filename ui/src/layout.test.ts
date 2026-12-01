import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsScrollIntoView } from './layout.ts';

const VIEWPORT = 800;

// The whole section is on screen: scrolling would only make the page jump under the reader's eyes.
test('a detail section that fits on screen as a whole is left alone', () => {
  assert.equal(needsScrollIntoView({ top: 120, bottom: 700 }, VIEWPORT), false);
  assert.equal(needsScrollIntoView({ top: 0, bottom: 800 }, VIEWPORT), false); // exactly fits
});

// The heading is on screen near the bottom, but the chart is below the fold: that is not "visible".
test('a detail section whose heading is visible but whose bottom is below the fold is scrolled to', () => {
  assert.equal(needsScrollIntoView({ top: 700, bottom: 1400 }, VIEWPORT), true);
  assert.equal(needsScrollIntoView({ top: 120, bottom: 801 }, VIEWPORT), true); // 1 px cut off
});

// Entirely below the fold.
test('a detail section below the fold is scrolled to', () => {
  assert.equal(needsScrollIntoView({ top: 1200, bottom: 1900 }, VIEWPORT), true);
});

// Scrolled past (its top above the viewport): bring the top back.
test('a detail section whose top is above the viewport is scrolled to', () => {
  assert.equal(needsScrollIntoView({ top: -300, bottom: 400 }, VIEWPORT), true);
});

// Taller than the screen: it can never fit, so it is always brought to its top (a no-op when already there).
test('a detail section taller than the viewport is always scrolled to its top', () => {
  assert.equal(needsScrollIntoView({ top: 16, bottom: 1100 }, VIEWPORT), true);
});
