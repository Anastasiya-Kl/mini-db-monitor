import { splitUnits } from '../format';

/**
 * A formatted value with its units in smaller, muted text ("9 min 29 s": the numbers big, "min" and "s" small).
 * The text content stays exactly the formatted string, so screen readers and copy/paste get "9 min 29 s".
 */
export function Quantity({ text }: { text: string }) {
  return (
    <>
      {splitUnits(text).map((part, index) =>
        part.unit ? (
          // Index keys are fine: the parts of one string never reorder.
          <span key={index} className="unit">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
