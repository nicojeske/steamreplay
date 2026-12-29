import type { ClipTranscript, CorrectionSave, LoadedTranscription, SavedCorrection } from "../bindings";
import { adoptPersons, firstSave, laterSave, MIC_LABEL, wordlessRecorder, type Persons, type SaveBody } from "./correctionModel";
import type { IpcError } from "./ipc";
import { createSaver, type SaverState } from "./saver";

/**
 * Debounced autosave of a Correction, after Fireshare's web editor (`correctionAutosave.js`). Every
 * save is whole; it says which Correction it extends and at which revision (`null` and `null` start
 * one). One save is in flight at a time, so the next one is based on what the last one returned.
 *
 * Fireshare refuses a save that extends a Correction that no longer exists (reverted, or replaced
 * by a forced re-run) with the `correctionReset` error kind, and one made on an older state of the
 * clip with `correctionOutdated`; one that starts a Correction on a transcript that was replaced by
 * a new transcription is refused with `transcriptOutdated`. Then the saver stops and calls
 * `onRefused`. A Fireshare before 1.19 keeps no revisions: its answers have none, so none are stated.
 *
 * Where it differs from the web editor, which forgets a save once it is sent: a failed save is kept
 * until it or a newer one is stored, it is repeated by itself after network and server errors, and
 * its error stays in the state until then (see `saver.ts`). If Fireshare stored a save whose answer
 * got lost, the repeated one is refused as outdated.
 */

export type SaveState = SaverState & { correctionId: string | null };

/** The Correction a save or a revert is based on; `revision` `null`: Fireshare keeps none. */
export type Base = { id: string; revision: number | null };

/**
 * What the save that starts a Correction states as the transcription its words are from: an `id` of
 * `null` for a clip that had no transcript, and nothing at all if Fireshare named none, as before 1.22.
 */
export const loadedTranscription = (transcript: Pick<ClipTranscript, "transcription"> | null): LoadedTranscription | null => {
  if (transcript === null) return { id: null };
  return transcript.transcription === null ? null : { id: transcript.transcription };
};

/** What a loaded transcript decides about its saves. A Clip Context's transcript is one. */
export type Loaded = { correction: Base | null; transcription: string | null; fromTracks: boolean };

type Options = {
  /** Stores a save. */
  send: (save: CorrectionSave) => Promise<SavedCorrection>;
  /** The Correction the editor opened with. */
  correction: Base | null;
  /** The `loadedTranscription` of the transcript the editor opened with. */
  transcription?: LoadedTranscription | null;
  /** The Speakers' Persons as the editor opened with them. */
  persons?: Persons;
  /** Fireshare made the Transcript from the clip's Tracks: a save names the Recorder only when that changed. */
  fromTracks?: boolean;
  /** Resolves once a save may be built and sent. */
  ready?: () => Promise<unknown>;
  delay?: number;
  onChange?: (state: SaveState) => void;
  /** Fireshare kept other names than the editor had when it started the Correction: `adopt` puts them into a doc. */
  onKept?: (adopt: (persons: Persons) => Persons) => void;
  onRefused?: (refusal: IpcError) => void;
};

export function createAutosaver({ send, correction, transcription = null, persons = {}, fromTracks = false, ready, delay = 1500, onChange = () => {}, onKept = () => {}, onRefused }: Options) {
  let base: Base | null = correction && { id: correction.id, revision: correction.revision };
  /** The names as Fireshare has them, as far as the editor knows. */
  let known = persons;

  const stored = ({ correction }: SavedCorrection) => {
    base = { id: correction.id, revision: correction.revision };
  };

  /** Fireshare has the Recorder's name as a stored save said it. */
  const learnRecorder = (said: Persons) => {
    if (MIC_LABEL in said) known = { ...known, [MIC_LABEL]: said[MIC_LABEL] };
  };

  /** Extends the Correction `on`. */
  const extend = async (on: Base, body: SaveBody) => {
    const { words, persons } = fromTracks ? laterSave(body, known) : body;
    stored(await send({ extends: on.id, revision: on.revision, transcription: null, untouched: [], words, persons }));
    learnRecorder(persons);
  };

  /** Starts the Correction, leaving the names the editor did not change to Fireshare. */
  const start = async (body: SaveBody) => {
    const at = known;
    const first = firstSave(fromTracks ? wordlessRecorder(body, at) : body, at);
    const answer = await send({ extends: null, revision: null, transcription, words: body.words, ...first });
    stored(answer);
    learnRecorder(first.persons);
    // Without a revision Fireshare was told every name.
    if (answer.correction.revision === null) return;
    // A name left out that it did not keep was cleared by somebody else meanwhile.
    const kept = { ...Object.fromEntries(first.untouched.map((label) => [label, null])), ...answer.keptPersons };
    const adopt = (names: Persons) => adoptPersons(names, at, kept as Persons);
    known = adopt(known);
    saver.amend((waiting) => ({ ...waiting, persons: adopt(waiting.persons) }));
    onKept(adopt);
  };

  const state = (s: SaverState): SaveState => ({ ...s, correctionId: base?.id ?? null });
  const saver = createSaver<SaveBody>({
    send: async (body) => {
      if (ready) await ready();
      if (base === null) await start(body);
      else await extend(base, body);
    },
    merge: (_older, newer) => newer,
    delay,
    onChange: (s) => onChange(state(s)),
    onRefused,
  });
  return {
    ...saver,
    state: () => state(saver.state()),
    /** What a revert is based on. */
    base: () => base,
    /** A name was stored by itself, so Fireshare has it now. */
    named(label: string, personId: number | null) {
      known = { ...known, [label]: personId };
    },
  };
}

export type Autosaver = ReturnType<typeof createAutosaver>;
