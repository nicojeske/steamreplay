// The clips of To review: which there are, in which groups and order, and which one comes next.

import type { ClipReviewState, QueuedClip, UploadedClip } from "../bindings";
import { chipOf, videoIdOf } from "./reviewState";

/** A clip on Fireshare as To review lists it and the clip editor opens it, whoever uploaded it. */
export type QueueEntry = {
  videoId: string;
  /** The share link. */
  url: string;
  title: string;
  /** Who uploaded it; `null` if Fireshare didn't say. */
  uploader: string | null;
  /** Uploaded through the connected account or, if Fireshare didn't say, from this PC. */
  own: boolean;
  game: string | null;
  /** In seconds, uncut. */
  duration: number | null;
  /** Awaiting review with a saved Correction: started, not finished. */
  edited: boolean;
  /** Who else has it open for review, as of the last read. Empty also if Fireshare didn't say. */
  reviewing: readonly string[];
  /** The recording it was cut from, for a clip uploaded from this PC. */
  recording: string | null;
  /** Its file on this PC; `null`: there is none. */
  clipPath: string | null;
  /** Where it stands in its group: later ones have a higher number. */
  place: number;
};

/** What the queue is made from. */
export type QueueSource = {
  /** The connected Fireshare. */
  server: string | null;
  /** The clips awaiting review, longest waiting first; `null`: this Fireshare doesn't let a token read them. */
  waiting: readonly QueuedClip[] | null;
  /** The clips uploaded from this PC, and where they stand. */
  uploads: readonly UploadedClip[];
  states: ReadonlyMap<string, ClipReviewState>;
};

export type ReviewQueue = {
  /** The clips awaiting review, from top to bottom; no group is empty. */
  groups: { title: string; entries: QueueEntry[] }[];
  /** This PC's uploads Fireshare could not transcribe. */
  failed: QueueEntry[];
  /** How many clips await review. */
  count: number;
  /** Every upload from this PC by its video id, whatever its state; as listed, if it is. */
  uploads: ReadonlyMap<string, QueueEntry>;
};

/** To review. Without Fireshare's own queue it has only this PC's uploads. */
export function reviewQueue(source: QueueSource): ReviewQueue {
  const uploads = uploadEntries(source);
  const kindOf = (e: QueueEntry) => chipOf(source.states.get(e.videoId))?.kind;
  const listed = source.waiting?.map((clip) => waitingEntry(clip, uploads.get(clip.videoId)));
  const groups = listed
    ? [
        { title: "My clips", entries: listed.filter((e) => e.own) },
        { title: "From others", entries: listed.filter((e) => !e.own) },
      ]
    : [{ title: "Awaiting review", entries: [...uploads.values()].filter((e) => kindOf(e) === "awaiting") }];
  const failed = [...uploads.values()].filter((e) => kindOf(e) === "failed");
  for (const e of listed ?? []) if (uploads.has(e.videoId)) uploads.set(e.videoId, e);
  return {
    groups: groups.filter((g) => g.entries.length > 0),
    failed,
    count: groups.reduce((n, g) => n + g.entries.length, 0),
    uploads,
  };
}

/**
 * "Next clip" after `current`: the one below it in the list, or below where it stood if it isn't
 * listed any more, and from the top again after the last. Never `current` itself, which may still be
 * listed after its review, and none that others have open. `null`: no such clip is left.
 */
export function nextClip(queue: ReviewQueue, current: QueueEntry): QueueEntry | null {
  const all = listedEntries(queue);
  const at = all.findIndex((e) => e.videoId === current.videoId);
  const below = at >= 0 ? at + 1 : all.findIndex((e) => isBelow(e, current));
  const order = below < 0 ? all : [...all.slice(below), ...all.slice(0, below)];
  return order.find((e) => e.videoId !== current.videoId && !isTaken(e)) ?? null;
}

/** The clips awaiting review, from top to bottom. */
export const listedEntries = (queue: ReviewQueue): QueueEntry[] => queue.groups.flatMap((g) => g.entries);

/** How many are left to review, `current` among them until it is `reviewed`, also before the list is read again. */
export function leftToReview(queue: ReviewQueue, current: QueueEntry, reviewed: boolean): number {
  const listed = reviewed && listedEntries(queue).some((e) => e.videoId === current.videoId);
  return queue.count - (listed ? 1 : 0);
}

/** Whether two lists of names, as of who has a clip open, say the same. */
export const sameNames = (a: readonly string[], b: readonly string[]) => a.join("\n") === b.join("\n");

const isTaken = (e: QueueEntry) => e.reviewing.length > 0;

/** Why there is no `nextClip`: clips are left besides `current`, but others have all of them open. */
export function othersHaveTheRest(queue: ReviewQueue, current: QueueEntry): boolean {
  const rest = listedEntries(queue).filter((e) => e.videoId !== current.videoId);
  return rest.length > 0 && rest.every(isTaken);
}

const isBelow = (e: QueueEntry, other: QueueEntry) => (e.own === other.own ? e.place > other.place : other.own);

/** "Tim is reviewing", "Tim and Ana are reviewing": who has a clip open. At least one name. */
export function areReviewing(names: readonly string[]): string {
  const [last, ...before] = [...names].reverse();
  return before.length > 0 ? `${before.reverse().join(", ")} and ${last} are reviewing` : `${last} is reviewing`;
}

/** The upload from this PC behind a share link of the server `server`, as an editor entry; `null` for any other link. */
export function entryOfUrl(queue: ReviewQueue, url: string, server: string | null): QueueEntry | null {
  const videoId = videoIdOf(url, server);
  return (videoId && queue.uploads.get(videoId)) || null;
}

/** A clip of Fireshare's queue, with what this PC knows of it if it was uploaded here. */
const waitingEntry = (clip: QueuedClip, upload: QueueEntry | undefined): QueueEntry => ({
  videoId: clip.videoId,
  url: clip.url,
  title: clip.title ?? upload?.title ?? "Untitled clip",
  uploader: clip.uploader,
  own: clip.own,
  game: clip.game,
  duration: clip.duration,
  edited: clip.hasCorrection,
  reviewing: clip.reviewing,
  recording: upload?.recording ?? null,
  clipPath: upload?.clipPath ?? null,
  place: (clip.heldAt && Date.parse(clip.heldAt)) || 0,
});

/**
 * This PC's uploads to the connected server, whatever their state, by video id and in the ledger's
 * order. Of a clip uploaded twice, the upload whose file is there counts.
 */
function uploadEntries({ uploads, server, states }: QueueSource): Map<string, QueueEntry> {
  const entries = new Map<string, QueueEntry>();
  uploads.forEach((u, place) => {
    const videoId = videoIdOf(u.url, server);
    if (!videoId) return;
    const earlier = entries.get(videoId);
    if (earlier && (earlier.clipPath || !u.exists)) return;
    entries.set(videoId, {
      videoId,
      url: u.url,
      title: u.title,
      uploader: null,
      own: true,
      game: null,
      duration: null,
      edited: chipOf(states.get(videoId))?.edited ?? false,
      reviewing: [],
      recording: u.recording,
      clipPath: u.exists ? u.clipPath : null,
      place: earlier?.place ?? place,
    });
  });
  return entries;
}
