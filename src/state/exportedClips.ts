import { useEffect } from "react";
import { create } from "zustand";
import { commands, type ExportedClip_Serialize as ExportedClip } from "../bindings";
import { unwrap } from "../lib/ipc";
import { useExports } from "./exports";

type Store = {
  /** The recording the clips belong to. */
  id: string | null;
  /** The clips exported from it, in time order. Empty while they are not read or when reading failed. */
  clips: readonly ExportedClip[];
  /** Reads the recording's export log again. Keeps showing the old clips while it reads. */
  load: (id: string) => Promise<void>;
};

export const useExportedClips = create<Store>((set, get) => ({
  id: null,
  clips: [],
  load: async (id) => {
    if (get().id !== id) set({ id, clips: [] });
    let clips: readonly ExportedClip[];
    try {
      clips = await unwrap(commands.getExportedClips(id));
    } catch (e) {
      // The lane is an aid: a log that can't be read leaves it hidden instead of raising an error.
      console.warn("exported clips", e);
      return;
    }
    // The recording may have changed while reading.
    if (get().id === id) set({ clips });
  },
}));

/**
 * Loads the open recording's exported clips and reloads them whenever an export or upload
 * finishes (`recentSeq`), so a new clip shows without reopening the recording. Mounted with the
 * editor.
 */
export function useLoadExportedClips(id: string) {
  const seq = useExports((s) => s.recentSeq);
  useEffect(() => {
    void useExportedClips.getState().load(id);
  }, [id, seq]);
}
