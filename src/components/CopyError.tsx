import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { withDetails } from "../lib/failure";
import { toast } from "../state/toasts";

/** Copies an error with its technical details. Nothing when it has none: the text says all there is. */
export function CopyError({ message, details }: { message: string; details: string | undefined }) {
  if (!details) return null;
  const copy = () => writeText(withDetails(message, details)).then(() => toast.info("Error copied"), toast.error);
  return (
    <button type="button" className="link-button" title="Copy the error with its technical details" onClick={() => void copy()}>
      Copy
    </button>
  );
}
