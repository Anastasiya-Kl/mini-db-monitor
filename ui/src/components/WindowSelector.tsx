import { type TopQueriesWindow, WINDOWS } from '../timeWindow';

type Props = { value: TopQueriesWindow; onChange: (minutes: TopQueriesWindow) => void };

/**
 * 5 / 15 / 60 minutes as native radio buttons: one tab stop, arrow keys move and select, and screen readers
 * announce "radio, 2 of 3", all without custom keyboard code. Styled as a segmented control.
 */
export function WindowSelector({ value, onChange }: Props) {
  return (
    <fieldset className="window-selector">
      {/* Named for screen readers ("Time window, radio group"); the segmented control needs no visible legend. */}
      <legend className="visually-hidden">Time window</legend>
      {WINDOWS.map((minutes) => (
        <label key={minutes}>
          <input
            type="radio"
            name="top-queries-window"
            value={minutes}
            checked={minutes === value}
            onChange={() => onChange(minutes)}
          />
          {minutes} min
        </label>
      ))}
    </fieldset>
  );
}
