import type { HighlightRecord, Segment } from "../bindings";
import { cutSegments, gapsBetween, leadInto, stepBy, stepTaken, withoutCuts, type Cut } from "../lib/cuts";
import { outerBounds } from "../lib/suggestions";
import { editSegments, isInFlight, owningSuggestion, playOn, savedSegments, stepSegments, suggestionToStep, useHighlights } from "./highlights";
import { toast } from "./toasts";
import { useView, type CutSelection } from "./view";

/** What a cut comes out of: its name in a hint, its segments now, and how to make others of them as one step for Undo. */
type CutTarget = { name: string; segments: readonly Segment[]; edit: (segments: readonly Segment[]) => void };

/** The suggestion that owns the in/out selection and what that makes of it; null when it is free or outside the suggestion's segment. */
function selectionOwner(): { r: HighlightRecord; segments: Segment[] } | null {
  const r = owningSuggestion();
  const segments = r ? savedSegments(r) : null;
  return r && segments ? { r, segments } : null;
}

/** The in/out selection with its cuts; null without one. */
function cutSelection(): CutSelection | null {
  const { inS, outS, cuts } = useView.getState();
  return inS === null || outS === null || inS === outS ? null : { inS, outS, cuts };
}

/**
 * What the selection exports, plays and shows, in time order: the segments of the suggestion that
 * owns it as a whole, else (a kept highlight's, one segment's or a free one) the selection minus
 * its cuts. Null without a selection.
 */
export function selectionSegments(): Segment[] | null {
  const owner = selectionOwner();
  if (owner && useHighlights.getState().draft?.active === null) return owner.segments;
  const selection = cutSelection();
  return selection && withoutCuts(selection.inS, selection.outS, selection.cuts);
}

/** `selectionSegments`, kept current. */
export function useSelectionSegments(): Segment[] | null {
  useView((s) => s.inS);
  useView((s) => s.outS);
  useView((s) => s.cuts);
  useView((s) => s.selectionSeq);
  useHighlights((s) => s.state);
  useHighlights((s) => s.selectedId);
  useHighlights((s) => s.draft);
  return selectionSegments();
}

/** Makes `segments` what is left of `selection`, as one step for Undo. Cuts that an end moved over stay. */
function editFreeSelection(selection: CutSelection, segments: readonly Segment[]) {
  const { startS: inS, endS: outS } = outerBounds({ segments });
  const outside = (side: "before" | "after") => selection.cuts.filter((c) => (side === "before" ? c.toS <= inS : c.fromS >= outS));
  const view = useView.getState();
  view.editSelection(
    { inS, outS, cuts: [...outside("before"), ...gapsBetween(segments), ...outside("after")] },
    stepTaken(view.cutSteps, selection),
  );
}

const nothingTo = (what: string) => `Nothing to ${what}: select a suggestion or a stretch of the recording`;

/** Says so when there is no selection to export. */
export function hintNothingToExport() {
  if (!selectionSegments()) toast.info(nothingTo("export"));
}

/** What a cut would come out of now, or why there is nothing to cut. */
function cutTarget(): CutTarget | string {
  const owner = selectionOwner();
  if (owner) {
    const { id: recording } = useHighlights.getState();
    if (recording && isInFlight(recording, owner.r.id)) return "Its clip is already being saved";
    return { name: "this suggestion", segments: owner.segments, edit: (s) => editSegments(owner.r, s) };
  }
  const selection = cutSelection();
  const segments = selectionSegments();
  if (!selection || !segments) return nothingTo("cut");
  return { name: "the selection", segments, edit: (s) => editFreeSelection(selection, s) };
}

const REFUSED: Record<Exclude<Cut["kind"], "cut">, (name: string) => string> = {
  empty: () => "Move the playhead to the other end of the cut",
  outside: (name) => `The cut doesn't touch ${name}`,
  nothingLeft: (name) => `The cut would leave nothing of ${name}`,
};

/**
 * Marks one end of a cut at the playhead or, with one marked, takes the stretch from there to the
 * playhead out of the suggestion that owns the selection, else out of the selection, and plays
 * across the join. With nothing to cut, or a cut that can't be made, a hint says so and nothing changes.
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
    toast.info(REFUSED[cut.kind](target.name));
    return;
  }
  target.edit(cut.segments);
  view.setCutFrom(null);
  view.seek(leadInto(cut.segments, Math.min(cutFromS, playheadS)));
  view.setSkips(gapsBetween(cut.segments));
  view.requestPlay();
}

/**
 * Takes back the last cut of the selection or, when it has none, the last trim, cut, drop or merge
 * of the suggestion that owns it. Moving the ends of a selection that no suggestion owns is no step.
 * False when there is none, so the key does nothing.
 */
export const undoSegments = () => step(-1);

/** Makes the step again that `undoSegments` took back. False when there is none. */
export const redoSegments = () => step(1);

function step(dir: -1 | 1): boolean {
  const { id: recording, approvingId } = useHighlights.getState();
  // While the approve picker is open, what it saves stays as it is.
  if (approvingId !== null) return false;
  // A selection inside the suggestion that owns it has no steps of its own; one outside can have been cut.
  if (!selectionOwner() && stepFreeSelection(dir)) return true;
  const r = suggestionToStep();
  return !!recording && !!r && !isInFlight(recording, r.id) && stepSegments(r, dir);
}

function stepFreeSelection(dir: -1 | 1): boolean {
  const view = useView.getState();
  const now = cutSelection();
  const before = selectionSegments();
  const next = now && stepBy(view.cutSteps, now, dir);
  if (!before || !next) return false;
  view.editSelection(next.state, next.steps);
  playOn(before, selectionSegments() ?? before);
  return true;
}

/** Goes to where the selection starts for a pass over it, which skips its gaps. The start, or null without a selection. */
export function startPass(): number | null {
  const segments = selectionSegments();
  if (!segments) return null;
  const view = useView.getState();
  view.seek(segments[0].startS);
  view.setSkips(gapsBetween(segments));
  return segments[0].startS;
}

/** Plays the selection from its start, looping. */
export function playSelection() {
  if (startPass() === null) return;
  const view = useView.getState();
  view.setLoop(true);
  view.requestPlay();
}
