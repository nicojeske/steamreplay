import { useReviewChip } from "../../state/reviewStates";

/** Where the Clip transcript behind a Fireshare link stands. Nothing for a link with no known state. */
export function ReviewChip({ url }: { url: string | null | undefined }) {
  const chip = useReviewChip(url);
  if (!chip) return null;
  return (
    <span className={`review-chip review-${chip.kind}`} title={`Clip transcript: ${chip.label.toLowerCase()}${chip.edited ? " (edited)" : ""}`}>
      {chip.label}
      {chip.edited && <em>edited</em>}
    </span>
  );
}
