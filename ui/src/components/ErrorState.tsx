import { ApiError } from '../api';
import { describeError } from '../errors';

type Props = {
  /** What failed, in the reader's words, e.g. "Couldn't load the collector status". */
  title: string;
  error: Error;
  onRetry: () => void;
};

/**
 * The error state of every data area: what failed, the real error text (small monospace, with the code), a setup
 * hint if known, and Retry on the right.
 */
export function ErrorState({ title, error, onRetry }: Props) {
  const hint = error instanceof ApiError ? error.hint : undefined;
  // A human line first when we know what the error means (e.g. "Network error: can't reach Supabase"), then the
  // raw text in small monospace.
  const described = describeError(error instanceof ApiError ? error : { message: error.message });
  return (
    <div className="error-state" role="alert">
      <div className="error-state-body">
        <p className="error-state-title">{title}</p>
        {described.title ? <p className="error-state-human">{described.title}</p> : null}
        <p className="error-state-message">
          <code>{described.detail}</code>
        </p>
        {/* The timeout hint would only repeat the network line. */}
        {hint && described.title === null ? <p className="error-state-hint">{hint}</p> : null}
      </div>
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
