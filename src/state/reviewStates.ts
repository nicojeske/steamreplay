import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { commands, type ClipReviewState, type UploadedClip } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { chipOf, entryOfUrl, queueOf, shouldPoll, videoIdOf, type Chip, type QueueEntry } from "../lib/reviewState";
import { useExports } from "./exports";
import { connectedServer, fireshareCall, useConnectedServer, useFireshare } from "./fireshare";

/** How long to wait between two reads while a clip is Transcribing. A guess until real scribe times are known. */
export const POLL_MS = 30_000;

type Store = {
  /** Where each uploaded clip stands on Fireshare, by video id. Memory only. Clips Fireshare didn't answer for are absent. */
  states: ReadonlyMap<string, ClipReviewState>;
  /** The clips SteamReplay uploaded, as of the last read. */
  uploads: readonly UploadedClip[];
  /** Why the last read failed. */
  error: string | null;
};

export const useReviewStates = create<Store>(() => ({ states: new Map(), uploads: [], error: null }));

let timer: ReturnType<typeof setTimeout> | null = null;
/** Counts reads; an answer that arrives after a newer read started is dropped. */
let readSeq = 0;

function cancelTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/** Cancels the next poll and drops a read still in flight, so it cannot schedule another. */
export function stopReviewPolling() {
  cancelTimer();
  readSeq++;
}

/** The clips someone waits for, whatever the last states say. */
const awaited = new Set<symbol>();

/**
 * Keeps reading the states every [`POLL_MS`] until the returned function is called, for the open clip:
 * what Fireshare says of it alone can be newer than the states, which may not have it Transcribing.
 */
export function keepPolling(): () => void {
  const me = Symbol();
  awaited.add(me);
  if (timer === null) schedule();
  return () => void awaited.delete(me);
}

const pollAgain = (states: ReadonlyMap<string, ClipReviewState>) => awaited.size > 0 || shouldPoll(states.values());

/**
 * Reads the states of every clip SteamReplay uploaded to the connected Fireshare in one call, then
 * schedules the next read in [`POLL_MS`] if a clip is still Transcribing or awaited (`keepPolling`). A Fireshare without review
 * support, no connection or no linked upload leaves no states. A failed read keeps the earlier ones.
 */
export async function refreshReviewStates(): Promise<void> {
  cancelTimer();
  const seq = ++readSeq;
  const server = connectedServer(useFireshare.getState().config);
  let uploads: readonly UploadedClip[] = [];
  let states = new Map<string, ClipReviewState>();
  try {
    if (server) {
      uploads = await unwrap(commands.listUploadedClips());
      const ids = [...new Set(uploads.flatMap((u) => videoIdOf(u.url, server) ?? []))];
      if (ids.length > 0) {
        const reply = await fireshareCall(commands.fireshareReviewStates(ids));
        if (reply.supported) states = new Map(reply.clips.map((c) => [c.videoId, c]));
      }
    }
  } catch (e) {
    console.warn("review states", e);
    // Keep what is shown, and keep asking if something was still being transcribed.
    if (seq !== readSeq) return;
    useReviewStates.setState({ error: errorMessage(e) });
    if (pollAgain(useReviewStates.getState().states)) schedule();
    return;
  }
  // A newer read started while this one waited: its answer is the current one.
  if (seq !== readSeq) return;
  useReviewStates.setState({ states, uploads, error: null });
  if (pollAgain(states)) schedule();
}

function schedule() {
  cancelTimer();
  timer = setTimeout(() => {
    timer = null;
    void refreshReviewStates();
  }, POLL_MS);
}

/** The chip for a clip's share link; `null` for a foreign, deleted, never-held or unsupported link, or no link. */
export function useReviewChip(url: string | null | undefined): Chip | null {
  const server = useConnectedServer();
  const id = url ? videoIdOf(url, server) : null;
  return useReviewStates((s) => (id ? chipOfCached(s.states.get(id)) : null));
}

/** The clips of the connected Fireshare that wait for a review, and those it could not transcribe. */
export function useReviewQueue(): ReturnType<typeof queueOf> {
  const server = useConnectedServer();
  const states = useReviewStates((s) => s.states);
  const uploads = useReviewStates((s) => s.uploads);
  return useMemo(() => queueOf(uploads, states, server), [uploads, states, server]);
}

/** The upload behind a share link, for opening its clip editor; `null` for a link SteamReplay did not upload. */
export function useClipEntry(url: string | null | undefined): QueueEntry | null {
  const server = useConnectedServer();
  const uploads = useReviewStates((s) => s.uploads);
  return useMemo(() => (url ? entryOfUrl(uploads, url, server) : null), [uploads, url, server]);
}

// `chipOf` makes a new object on each call; zustand would re-render on every store change without this.
const chips = new WeakMap<ClipReviewState, Chip | null>();
function chipOfCached(s: ClipReviewState | undefined): Chip | null {
  if (!s) return null;
  if (!chips.has(s)) chips.set(s, chipOf(s));
  return chips.get(s) ?? null;
}

/**
 * Reads the states at app start and again whenever the connection changes or an export or upload
 * finishes (`recentSeq`), so a clip uploaded now shows Transcribing. Mounted once, with the app.
 */
export function useReviewStatesLoading() {
  const server = useConnectedServer();
  const seq = useExports((s) => s.recentSeq);
  useEffect(() => {
    void refreshReviewStates();
    return stopReviewPolling;
  }, [server, seq]);
}
