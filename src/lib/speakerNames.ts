import { IpcError } from "./ipc";
import { createSaver, type SaverState } from "./saver";

/** The Person of each Speaker label to store; `null` takes the name off. */
export type SpeakerNames = Record<string, number | null>;

type Options = {
  /** Stores one Speaker's Person. */
  send: (label: string, personId: number | null) => Promise<void>;
  onChange?: (state: SaverState) => void;
};

/**
 * Stores Speaker names on a clip without a Correction, one request per Speaker. They are kept and
 * repeated like a Correction save (see `saver.ts`); of several names for one Speaker the newest counts.
 */
export function createNameSaver({ send, onChange }: Options) {
  const saver = createSaver<SpeakerNames>({
    // Takes each stored name out of `names`, so that after a failure only the others are kept.
    send: async (names) => {
      let refusal: unknown = null;
      for (const [label, personId] of Object.entries(names)) {
        try {
          await send(label, personId);
          delete names[label];
        } catch (e) {
          // One refused name does not hold up the others; without the server there is no point in going on.
          if (e instanceof IpcError && e.kind === "unavailable") throw e;
          refusal ??= e;
        }
      }
      if (refusal !== null) throw refusal;
    },
    merge: (older, newer) => ({ ...older, ...newer }),
    delay: 0,
    onChange,
  });
  return { ...saver, edit: (names: SpeakerNames) => saver.edit({ ...names }) };
}

export type NameSaver = ReturnType<typeof createNameSaver>;
