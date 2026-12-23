import type { CorrectionSave } from "../bindings";
import type { SaveBody } from "./correctionModel";
import { createSaver, type SaverState } from "./saver";

/**
 * Debounced autosave of a Correction, after Fireshare's web editor (`correctionAutosave.js`). Every
 * save is whole; it says which Correction it extends (`null` starts one). One save is in flight at a
 * time, so a save made after a Correction was started extends the id that start returned.
 *
 * Fireshare refuses a save that extends a Correction that no longer exists (reverted, or replaced
 * by a forced re-run) with the `correctionReset` error kind: the saver stops and calls `onReset`.
 *
 * Where it differs from the web editor, which forgets a save once it is sent: a failed save is kept
 * until it or a newer one is stored, it is repeated by itself after network and server errors, and
 * its error stays in the state until then (see `saver.ts`). Repeating a start is safe: Fireshare
 * overwrites a Correction it already has when `extends` is `null`.
 */

export type SaveState = SaverState & { correctionId: string | null };

type Options = {
  /** Stores a save; resolves with the Correction's id. */
  send: (body: CorrectionSave) => Promise<{ id: string }>;
  /** The Correction the editor opened with. */
  correctionId: string | null;
  delay?: number;
  onChange?: (state: SaveState) => void;
  onReset?: () => void;
};

export function createAutosaver({ send, correctionId, delay = 1500, onChange = () => {}, onReset }: Options) {
  let id = correctionId;
  const saver = createSaver<SaveBody>({
    send: async (body) => {
      id = (await send({ extends: id, ...body })).id;
    },
    merge: (_older, newer) => newer,
    delay,
    onChange: (state) => onChange({ ...state, correctionId: id }),
    onReset,
  });
  return { ...saver, state: (): SaveState => ({ ...saver.state(), correctionId: id }) };
}

export type Autosaver = ReturnType<typeof createAutosaver>;
