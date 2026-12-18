import { create } from "zustand";
import type { QueueEntry } from "../lib/reviewState";

/** The clip open in the clip editor, which takes the main area while it is set. */
export const useClipEditor = create<{ entry: QueueEntry | null }>(() => ({ entry: null }));

export function openClipEditor(entry: QueueEntry) {
  useClipEditor.setState({ entry });
}

/**
 * Closes the editor. With `videoId`, only if it still shows that clip: a late close (after a flush)
 * for a clip left earlier must not close the one opened since.
 */
export function closeClipEditor(videoId?: string) {
  if (videoId === undefined || useClipEditor.getState().entry?.videoId === videoId) useClipEditor.setState({ entry: null });
}
