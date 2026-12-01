// Pure layout decisions (unit-tested in layout.test.ts).

/**
 * After a selection, scroll the query detail into view when it doesn't fit on screen as a whole (top above the
 * viewport or bottom below it); a fully visible section stays put. `rect` is getBoundingClientRect().
 */
export function needsScrollIntoView(rect: { top: number; bottom: number }, viewportHeight: number): boolean {
  return rect.top < 0 || rect.bottom > viewportHeight;
}
