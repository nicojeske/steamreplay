import type { Autosaver } from "./correctionAutosave";
import type { NameSaver } from "./speakerNames";

/** Where edits go: names on a clip without a Correction through the Speaker route, all else as the Correction. */
export type Savers = {
  correction: Autosaver;
  names: NameSaver;
  /** The person discarded the edits; `discard` sets it. */
  discarded: boolean;
};

export const isDirty = (s: Savers) => s.correction.dirty() || s.names.dirty();

export const flush = (s: Savers) => {
  s.correction.flush();
  s.names.flush();
};

export const dispose = (s: Savers) => {
  s.correction.dispose();
  s.names.dispose();
};

export const discard = (s: Savers) => {
  s.discarded = true;
  dispose(s);
};

export const settled = (s: Savers) => Promise.all([s.correction.settled(), s.names.settled()]);

/**
 * Sends the edits of `s` and waits for them before a review action. "go": the action may run.
 * "reset": the Correction was reset. "unsaved": an edit or a name was not stored. "gone": the
 * editor was closed, its edits discarded or the clip loaded again meanwhile, so nothing is to be
 * done. Without `requireStored` neither a reset nor an unstored edit stops the action.
 * `current` gives the savers of the open clip.
 */
export async function storeForReview(
  s: Savers,
  current: () => Savers | null,
  requireStored: boolean,
): Promise<"go" | "reset" | "unsaved" | "gone"> {
  flush(s);
  await settled(s);
  // A reset makes the editor load again, so it is looked at before the savers are.
  if (requireStored && s.correction.state().status === "reset") return "reset";
  if (s.discarded || current() !== s) return "gone";
  return requireStored && isDirty(s) ? "unsaved" : "go";
}
