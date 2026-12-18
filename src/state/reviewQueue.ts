import { openUrl } from "@tauri-apps/plugin-opener";
import type { QueueEntry } from "../lib/reviewState";
import { toast } from "./toasts";

/** Opens the clip on Fireshare. */
export function openInFireshare(entry: QueueEntry) {
  void openUrl(entry.url).catch(toast.error);
}

/**
 * What clicking a queue entry does. The clip editor (#90) replaces this body: it gets the entry
 * (`videoId`, `clipPath`, `exists`). Until then the clip opens on Fireshare.
 */
export function openQueueEntry(entry: QueueEntry) {
  openInFireshare(entry);
}
