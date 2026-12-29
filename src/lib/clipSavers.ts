import type { CorrectionSave, LoadedTranscription, SavedCorrection } from "../bindings";
import { createAutosaver, type Autosaver, type Base, type SaveState } from "./correctionAutosave";
import type { Persons } from "./correctionModel";
import type { IpcError } from "./ipc";
import type { SaverState } from "./saver";
import { createNameSaver, type NameSaver } from "./speakerNames";

/** Where edits go: names on a clip without a Correction through the Speaker route, all else as the Correction. */
export type Savers = {
  correction: Autosaver;
  names: NameSaver;
  /** The person discarded the edits; `discard` sets it. */
  discarded: boolean;
};

type Options = {
  /** The Correction the editor opened with. */
  correction: Base | null;
  /** The `loadedTranscription` of the transcript the editor opened with. */
  transcription?: LoadedTranscription | null;
  /** The Speakers' Persons as the editor opened with them. */
  persons: Persons;
  /** Fireshare made the Transcript from the clip's Tracks. */
  fromTracks: boolean;
  /** How long the Correction saver waits for further edits (ms). */
  delay: number;
  sendName: (label: string, personId: number | null) => Promise<void>;
  sendCorrection: (save: CorrectionSave) => Promise<SavedCorrection>;
  onChange?: (state: SaverState | SaveState) => void;
  onKept?: (adopt: (persons: Persons) => Persons) => void;
  onRefused?: (refusal: IpcError) => void;
};

/** The savers of one loaded clip. */
export function createSavers({ correction, transcription, persons, fromTracks, delay, sendName, sendCorrection, onChange, onKept, onRefused }: Options): Savers {
  const names: NameSaver = createNameSaver({
    send: async (label, personId) => {
      await sendName(label, personId);
      saver.named(label, personId);
    },
    onChange,
  });
  const saver: Autosaver = createAutosaver({
    send: sendCorrection,
    correction,
    transcription,
    persons,
    fromTracks,
    // A name still on its way would overwrite the one in this Correction if it came later, and make
    // the save after it outdated.
    ready: () => names.settled(),
    delay,
    onChange,
    onKept,
    onRefused,
  });
  return { correction: saver, names, discarded: false };
}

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
 * "refused": Fireshare refused a save, as the Correction was reset, or the clip changed or transcribed again meanwhile.
 * "unsaved": an edit or a name was not stored. "gone": the editor was closed, its edits discarded or
 * the clip loaded again meanwhile, so nothing is to be done. Without `requireStored` an unstored edit
 * does not stop the action. `current` gives the savers of the open clip.
 */
export async function storeForReview(
  s: Savers,
  current: () => Savers | null,
  requireStored: boolean,
): Promise<"go" | "refused" | "unsaved" | "gone"> {
  flush(s);
  await settled(s);
  // A refusal makes the editor load again, so it is looked at before the savers are.
  if (s.correction.state().status === "refused") return "refused";
  if (s.discarded || current() !== s) return "gone";
  return requireStored && isDirty(s) ? "unsaved" : "go";
}
