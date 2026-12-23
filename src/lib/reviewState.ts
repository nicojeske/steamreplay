import type { ClipReviewState, UploadedClip } from "../bindings";

/** What a chip says. */
export type ChipKind = "transcribing" | "awaiting" | "reviewed" | "skipped" | "failed";

export type Chip = {
  kind: ChipKind;
  label: string;
  /** Awaiting review with a saved Correction: started, not finished. */
  edited: boolean;
};

const LABELS: Record<ChipKind, string> = {
  transcribing: "Transcribing",
  awaiting: "Awaiting review",
  reviewed: "Reviewed",
  skipped: "Skipped",
  failed: "Transcription failed",
};

const chip = (kind: ChipKind, edited = false): Chip => ({ kind, label: LABELS[kind], edited });

/** The chip for a clip's scribe status, Review state and Correction flag; `null`: nothing to show. */
export function chipOf(s: ClipReviewState | undefined): Chip | null {
  if (!s) return null;
  if (s.scribeStatus === "pending" || s.scribeStatus === "running") return chip("transcribing");
  if (s.scribeStatus === "failed") return chip("failed");
  switch (s.reviewState) {
    case "awaiting_review":
      return chip("awaiting", s.hasCorrection);
    case "reviewed":
      return chip("reviewed");
    case "skipped":
      return chip("skipped");
    default:
      return null;
  }
}

/** The "To review" queue: clips awaiting review, and clips whose transcription failed. Input order is kept. */
export function groupQueue<T extends { videoId: string }>(
  items: readonly T[],
  states: ReadonlyMap<string, ClipReviewState>,
): { awaiting: T[]; failed: T[] } {
  const awaiting: T[] = [];
  const failed: T[] = [];
  for (const item of items) {
    const kind = chipOf(states.get(item.videoId))?.kind;
    if (kind === "awaiting") awaiting.push(item);
    else if (kind === "failed") failed.push(item);
  }
  return { awaiting, failed };
}

/** Whether to keep asking: while at least one clip is Transcribing. */
export function shouldPoll(states: Iterable<ClipReviewState>): boolean {
  for (const s of states) if (chipOf(s)?.kind === "transcribing") return true;
  return false;
}

/** `https://Clips.example.com/` and `https://clips.example.com` are the same server. */
const sameServer = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/**
 * The video id of a share link `<server>/w/<video id>` made on the connected server `server`.
 * `null` for a link to any other server (scheme and port count), a link that is no video page, or with
 * no server connected.
 */
export function videoIdOf(url: string, server: string | null): string | null {
  if (!server?.trim()) return null;
  const base = sameServer(server);
  const link = url.trim().replace(/[?#].*$/, "");
  if (link.length <= base.length || link.slice(0, base.length).toLowerCase() !== base) return null;
  const match = /^\/w\/([0-9a-fA-F]+)\/?$/.exec(link.slice(base.length));
  return match ? match[1] : null;
}

/** One row of the "To review" queue. */
export type QueueEntry = UploadedClip & { videoId: string };

/** The upload behind a share link of the connected server, as an editor entry; `null` for a link SteamReplay did not upload. */
export function entryOfUrl(uploads: readonly UploadedClip[], url: string, server: string | null): QueueEntry | null {
  const videoId = videoIdOf(url, server);
  if (!videoId) return null;
  const upload = uploads.find((u) => videoIdOf(u.url, server) === videoId);
  return upload ? { ...upload, videoId } : null;
}

/** Whether the chip's clip has a Clip transcript to open in the editor (not Transcribing, not failed). */
export const hasTranscript = (chip: Chip): boolean => chip.kind === "awaiting" || chip.kind === "reviewed" || chip.kind === "skipped";

/**
 * The "To review" queue for the uploads of the connected server `server`: Awaiting review and
 * Transcription failed. A clip uploaded twice appears once.
 */
export function queueOf(
  uploads: readonly UploadedClip[],
  states: ReadonlyMap<string, ClipReviewState>,
  server: string | null,
): { awaiting: QueueEntry[]; failed: QueueEntry[] } {
  return groupQueue(entriesOf(uploads, server), states);
}

/** The uploads of the server `server` in the queue's order, whatever their state. A clip uploaded twice appears once. */
function entriesOf(uploads: readonly UploadedClip[], server: string | null): QueueEntry[] {
  const seen = new Set<string>();
  const entries: QueueEntry[] = [];
  for (const u of uploads) {
    const videoId = videoIdOf(u.url, server);
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    entries.push({ ...u, videoId });
  }
  return entries;
}

/**
 * "Next clip" after `videoId`: the next clip awaiting review whose file is here, in the queue's
 * order and from the top again after the last. For a clip that isn't among the uploads, the first.
 * Never `videoId` itself, whose state may not have been read again yet. `null`: all reviewed.
 */
export function nextToReview(
  uploads: readonly UploadedClip[],
  states: ReadonlyMap<string, ClipReviewState>,
  server: string | null,
  videoId: string,
): QueueEntry | null {
  const all = entriesOf(uploads, server);
  const at = all.findIndex((e) => e.videoId === videoId);
  const order = at < 0 ? all : [...all.slice(at + 1), ...all.slice(0, at)];
  return groupQueue(order, states).awaiting.find((e) => e.exists) ?? null;
}
