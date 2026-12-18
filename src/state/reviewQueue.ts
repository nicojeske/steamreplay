import { openUrl } from "@tauri-apps/plugin-opener";
import type { QueueEntry } from "../lib/reviewState";
import { openClipEditor } from "./clipEditor";
import { toast } from "./toasts";

/** Opens the clip on Fireshare. */
export function openInFireshare(entry: QueueEntry) {
  void openUrl(entry.url).catch(toast.error);
}

/** What clicking a queue entry does: the clip editor takes the main area. */
export function openQueueEntry(entry: QueueEntry) {
  openClipEditor(entry);
}
