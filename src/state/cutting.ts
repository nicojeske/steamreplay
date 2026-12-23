import type { HighlightRecord, Segment } from "../bindings";
import { cutSegments, gapsBetween, leadInto, type Cut } from "../lib/cuts";
import { editSegments, isInFlight, OUTSIDE_SUGGESTION, savedSegments, selectedRecord, stepSegments, useHighlights } from "./highlights";
import { toast } from "./toasts";
import { useView } from "./view";

/** What a cut comes out of: its segments now, and how to make others of them as one step for Undo. */
type CutTarget = { segments: readonly Segment[]; edit: (segments: readonly Segment[]) => void };

/** The selected record if its segments can be edited: a suggestion or ignored record that isn't being approved. */
function editableRecord(): HighlightRecord | null {
  const { id: recording } = useHighlights.getState();
  const r = selectedRecord();
  return recording && r && r.status !== "kept" && !isInFlight(recording, r.id) ? r : null;
}

/** What a cut would come out of now, or why there is nothing to cut. */
function cutTarget(): CutTarget | string {
  const r = editableRecord();
  if (!r) {
    const selected = selectedRecord();
    return selected && selected.status !== "kept"
      ? "Its clip is already being saved"
      : "Nothing to cut: select a pending or ignored suggestion";
  }
  const segments = savedSegments(r);
  return segments ? { segments, edit: (s) => editSegments(r, s) } : OUTSIDE_SUGGESTION;
}

const REFUSED: Record<Exclude<Cut["kind"], "cut">, string> = {
  empty: "Move the playhead to the other end of the cut",
  outside: "The cut doesn't touch this suggestion",
  nothingLeft: "The cut would leave nothing of this suggestion",
};

/**
 * Marks one end of a cut at the playhead or, with one marked, takes the stretch from there to the
 * playhead out and plays across the join. With nothing to cut, or a cut that can't be made, a hint
 * says so and nothing changes.
 */
export function cutAtPlayhead() {
  const target = cutTarget();
  if (typeof target === "string") {
    toast.info(target);
    return;
  }
  const view = useView.getState();
  const { cutFromS, playheadS } = view;
  if (cutFromS === null) {
    view.setCutFrom(playheadS);
    return;
  }
  const cut = cutSegments(target.segments, cutFromS, playheadS);
  if (cut.kind !== "cut") {
    toast.info(REFUSED[cut.kind]);
    return;
  }
  target.edit(cut.segments);
  view.setCutFrom(null);
  view.seek(leadInto(cut.segments, Math.min(cutFromS, playheadS)));
  view.setSkips(gapsBetween(cut.segments));
  view.requestPlay();
}

/** Takes back the last cut, drop or merge of the selected suggestion. False when there is none, so the key does nothing. */
export const undoSegments = () => step(-1);

/** Makes the step again that `undoSegments` took back. False when there is none. */
export const redoSegments = () => step(1);

function step(dir: -1 | 1): boolean {
  const r = editableRecord();
  // While the approve picker is open, what it saves stays as it is.
  if (!r || useHighlights.getState().approvingId !== null) return false;
  return stepSegments(r, dir);
}

/** Goes to the in point for a pass over the selection, which skips the gaps of the record it belongs to. */
export function startPass() {
  const view = useView.getState();
  if (view.inS === null) return;
  const r = selectedRecord();
  view.seek(view.inS);
  view.setSkips(gapsBetween((r && savedSegments(r)) ?? []));
}

/** Plays the selection from its in point, looping. */
export function playSelection() {
  const view = useView.getState();
  if (view.inS === null) return;
  view.setLoop(true);
  startPass();
  view.requestPlay();
}
