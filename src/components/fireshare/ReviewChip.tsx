import { CircleAlert } from "lucide-react";
import { hasTranscript } from "../../lib/reviewState";
import { openClipEditor } from "../../state/clipEditor";
import { useClipEntry, useReviewChip } from "../../state/reviewStates";

/**
 * Where the Clip transcript behind a Fireshare link stands. Nothing for a link with no known state.
 * Once there is a transcript, the chip opens the clip editor for that upload (the way back to a clip
 * marked reviewed too early); `onOpen` runs after, e.g. to close a menu it sits in.
 */
export function ReviewChip({ url, onOpen }: { url: string | null | undefined; onOpen?: () => void }) {
  const chip = useReviewChip(url);
  const entry = useClipEntry(url);
  if (!chip) return null;
  const label = `Clip transcript: ${chip.label.toLowerCase()}${chip.edited ? " (edited)" : ""}`;
  const body = (
    <>
      {chip.kind === "failed" && <CircleAlert size={12} aria-hidden />}
      {chip.label}
      {chip.edited && <em>edited</em>}
    </>
  );
  if (!entry || !hasTranscript(chip)) {
    return (
      <span className={`review-chip review-${chip.kind}`} title={label}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`review-chip review-chip-button review-${chip.kind}`}
      title={`${label}. Open the transcript editor`}
      onClick={(e) => {
        // The chip sits in rows that select themselves when clicked.
        e.stopPropagation();
        openClipEditor(entry);
        onOpen?.();
      }}
    >
      {body}
    </button>
  );
}
