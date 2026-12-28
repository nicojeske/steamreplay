import { useEffect } from "react";
import { create } from "zustand";
import { commands, type ExportedClip_Serialize as ExportedClip } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { useExports } from "./exports";
import { movedClip, onVideoMoved, sinceThen, videoStart } from "./videoStart";

type Store = {
  /** The recording the clips belong to. */
  id: string | null;
  /** The clips exported from it, in time order. Empty while they are not read or when reading failed. */
  clips: readonly ExportedClip[];
  /** Why the last read failed. */
  error: string | null;
  /** Reads the recording's export log again. Keeps showing the old clips while it reads. */
  load: (id: string) => Promise<void>;
};

export const useExportedClips = create<Store>((set, get) => ({
  id: null,
  clips: [],
  error: null,
  load: async (id) => {
    if (get().id !== id) set({ id, clips: [], error: null });
    let clips: readonly ExportedClip[];
    try {
      const offsetS = videoStart(id);
      const read = await unwrap(commands.getExportedClips(id, offsetS));
      clips = read.map((c) => movedClip(c, sinceThen(id, offsetS)));
    } catch (e) {
      // The Exports track says so.
      if (get().id === id) set({ error: errorMessage(e) });
      return;
    }
    // The recording may have changed while reading.
    if (get().id === id) set({ clips, error: null });
  },
}));

onVideoMoved((recording, byS) => {
  const { id, clips } = useExportedClips.getState();
  if (id === recording) useExportedClips.setState({ clips: clips.map((c) => movedClip(c, byS)) });
});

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
