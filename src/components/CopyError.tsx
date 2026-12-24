import { copyError } from "../state/links";

/** Copies an error with its technical details. Nothing when it has none: the text says all there is. */
export function CopyError({ message, details }: { message: string; details: string | undefined }) {
  if (!details) return null;
  return (
    <button type="button" className="link-button" title="Copy the error with its technical details" onClick={() => void copyError(message, details)}>
      Copy
    </button>
  );
}
