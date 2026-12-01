import type { ReactNode } from 'react';

/** A calm note for empty states: a small grey dash badge and the text. */
export function SoftNote({ children }: { children: ReactNode }) {
  return (
    <div className="soft-note">
      <span className="soft-note-icon" aria-hidden="true">
        —
      </span>
      <p>{children}</p>
    </div>
  );
}
