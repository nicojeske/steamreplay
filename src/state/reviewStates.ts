import { useEffect } from "react";
import { create } from "zustand";
import { commands, type ClipReviewState, type UploadedClip } from "../bindings";
import { unwrap } from "../lib/ipc";
import { chipOf, shouldPoll, videoIdOf, type Chip } from "../lib/reviewState";
import { useExports } from "./exports";
import { isConfigured, useFireshare } from "./fireshare";

/** How long to wait between two reads while a clip is Transcribing. A guess until real scribe times are known. */
export const POLL_MS = 30_000;

type Store = {
  /** Where each uploaded clip stands on Fireshare, by video id. Memory only. Clips Fireshare didn't answer for are absent. */
  states: ReadonlyMap<string, ClipReviewState>;
  /** The clips SteamReplay uploaded, as of the last read. */
  uploads: readonly UploadedClip[];
};

export const useReviewStates = create<Store>(() => ({ states: new Map(), uploads: [] }));

let timer: ReturnType<typeof setTimeout> | null = null;
/** Counts reads; an answer that arrives after a newer read started is dropped. */
let readSeq = 0;

/** Cancels the next poll. */
export function stopReviewPolling() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/**
 * Reads the states of every clip SteamReplay uploaded to the connected Fireshare in one call, then
 * schedules the next read in [`POLL_MS`] if a clip is still Transcribing. A Fireshare without review
 * support, no connection or no linked upload leaves no states. A failed read keeps the earlier ones.
 */
export async function refreshReviewStates(): Promise<void> {
  stopReviewPolling();
  const seq = ++readSeq;
  const config = useFireshare.getState().config;
  let uploads: readonly UploadedClip[] = [];
  let states = new Map<string, ClipReviewState>();
  try {
    if (isConfigured(config)) {
      uploads = await unwrap(commands.listUploadedClips());
      const ids = [...new Set(uploads.flatMap((u) => videoIdOf(u.url, config?.url ?? null) ?? []))];
      if (ids.length > 0) {
        const reply = await unwrap(commands.fireshareReviewStates(ids));
        if (reply.supported) states = new Map(reply.clips.map((c) => [c.videoId, c]));
      }
    }
  } catch (e) {
    console.warn("review states", e);
    // Keep what is shown, and keep asking if something was still being transcribed.
    if (seq === readSeq && shouldPoll(useReviewStates.getState().states.values())) schedule();
    return;
  }
  // A newer read started while this one waited: its answer is the current one.
  if (seq !== readSeq) return;
  useReviewStates.setState({ states, uploads });
  if (shouldPoll(states.values())) schedule();
}

function schedule() {
  stopReviewPolling();
  timer = setTimeout(() => void refreshReviewStates(), POLL_MS);
}

/** The chip for a clip's share link; `null` for a foreign, deleted, never-held or unsupported link, or no link. */
export function useReviewChip(url: string | null | undefined): Chip | null {
  const server = useFireshare((s) => (isConfigured(s.config) ? s.config?.url ?? null : null));
  const id = url ? videoIdOf(url, server) : null;
  return useReviewStates((s) => (id ? chipOfCached(s.states.get(id)) : null));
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
  const server = useFireshare((s) => (isConfigured(s.config) ? (s.config?.url ?? null) : null));
  const seq = useExports((s) => s.recentSeq);
  useEffect(() => {
    void refreshReviewStates();
    return stopReviewPolling;
  }, [server, seq]);
}
