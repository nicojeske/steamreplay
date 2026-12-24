import type { QueueEntry } from "../lib/reviewState";
import { openClipEditor } from "./clipEditor";
import { openLink } from "./links";

/** Opens the clip on Fireshare. */
export function openInFireshare(entry: QueueEntry) {
  void openLink(entry.url);
}

/** What clicking a queue entry does: the clip editor takes the main area. */
export function openQueueEntry(entry: QueueEntry) {
  openClipEditor(entry);
}
