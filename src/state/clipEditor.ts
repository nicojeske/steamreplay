import { create } from "zustand";
import type { QueueEntry } from "../lib/reviewState";

/** The clip open in the clip editor, which takes the main area while it is set. */
export const useClipEditor = create<{ entry: QueueEntry | null }>(() => ({ entry: null }));

export function openClipEditor(entry: QueueEntry) {
  useClipEditor.setState({ entry });
}

export function closeClipEditor() {
  useClipEditor.setState({ entry: null });
}
