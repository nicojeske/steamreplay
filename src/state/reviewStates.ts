import { useEffect } from "react";
import { create } from "zustand";
import { commands, type ClipReviewState } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { entryOfUrl, reviewQueue, type QueueEntry, type QueueSource, type ReviewQueue } from "../lib/reviewQueue";
import { chipOf, shouldPoll, videoIdOf, type Chip } from "../lib/reviewState";
import { useExports } from "./exports";
import { connectedServer, fireshareCall, useConnectedServer, useFireshare } from "./fireshare";

/** How long to wait between two reads while a clip is Transcribing or To review shows. */
export const POLL_MS = 30_000;

/** What the last read found: where each clip stands (by video id; absent if Fireshare didn't answer for it) and which await review. Memory only. */
type Store = QueueSource & {
  /** The connected Fireshare has been read. Until then an empty list says nothing. */
  loaded: boolean;
  /** What awaits review is known: a read of it succeeded on this connection. */
  listRead: boolean;
  /** The connection this was read on. */
  connection: number;
  /** Why the last read failed. */
  error: string | null;
};

export const useReviewStates = create<Store>(() => ({
  server: null,
  waiting: null,
  states: new Map(),
  uploads: [],
  loaded: false,
  listRead: false,
  connection: 0,
  error: null,
}));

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

/** Who waits for news, whatever the last states say, and the clip they wait for, if it is one alone. */
const awaited = new Map<symbol, { videoId: string; server: string | null } | undefined>();

/**
 * Keeps reading every [`POLL_MS`] until the returned function is called: for the list of To review
 * while it shows, or for the open clip `videoId`. What Fireshare says of that clip alone can be newer
 * than the states, which may not have it Transcribing; its state is read whoever uploaded it.
 */
export function keepPolling(videoId?: string): () => void {
  const me = Symbol();
  awaited.set(me, videoId === undefined ? undefined : { videoId, server: connectedServer(useFireshare.getState().config) });
  if (timer === null) schedule();
  return () => void awaited.delete(me);
}

const pollAgain = (states: ReadonlyMap<string, ClipReviewState>) => awaited.size > 0 || shouldPoll(states.values());

/**
 * Reads the states of every clip SteamReplay uploaded to the connected Fireshare in one call and, if it
 * lets a token do that, the clips awaiting review. Then schedules the next read in [`POLL_MS`] if a clip
 * is still Transcribing or someone waits (`keepPolling`). A Fireshare without review support or no
 * connection leaves nothing. What could not be read stays as it was.
 */
export async function refreshReviewStates(): Promise<void> {
  cancelTimer();
  const seq = ++readSeq;
  const { config, connection } = useFireshare.getState();
  const server = connectedServer(config);
  // What another server or account was told is no earlier answer to this one.
  const last = useReviewStates.getState();
  if (last.server !== server || last.connection !== connection) useReviewStates.setState({ ...useReviewStates.getInitialState(), server, connection }, true);
  const before = useReviewStates.getState();
  const found: Store = { ...useReviewStates.getInitialState(), server, connection, loaded: true };
  try {
    if (server) {
      found.uploads = await unwrap(commands.listUploadedClips());
      // A clip followed on another server is none of this one's business.
      const followed = [...awaited.values()].map((a) => (a && a.server === server ? a.videoId : null));
      const ids = [...found.uploads.map((u) => videoIdOf(u.url, server)), ...followed].flatMap((id) => id ?? []);
      const reply = await fireshareCall(commands.fireshareReviewStates([...new Set(ids)]));
      if (reply.supported) found.states = new Map(reply.clips.map((c) => [c.videoId, c]));
      if (reply.tokenQueue) found.waiting = await readWaiting((e) => (found.error = e));
      found.listRead = reply.tokenQueue ? found.error === null || before.listRead : reply.supported;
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
  useReviewStates.setState(found, true);
  if (pollAgain(found.states)) schedule();
}

/** The clips awaiting review; if they can't be read, `onError` hears why and the earlier ones stay. The chips don't need them. */
async function readWaiting(onError: (message: string) => void) {
  try {
    return await fireshareCall(commands.fireshareReviewQueue());
  } catch (e) {
    console.warn("review queue", e);
    onError(errorMessage(e));
    return useReviewStates.getState().waiting ?? [];
  }
}

/** Notes who else has a listed clip open now: a report of the clip says so before the list is read again. */
export function noteReviewing(videoId: string, reviewing: string[]) {
  const same = (names: readonly string[]) => names.join("\n") === reviewing.join("\n");
  const { waiting } = useReviewStates.getState();
  if (!waiting?.some((c) => c.videoId === videoId && !same(c.reviewing))) return;
  useReviewStates.setState({ waiting: waiting.map((c) => (c.videoId === videoId ? { ...c, reviewing } : c)) });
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

// Made once per read: many rows ask for it.
let made: { from: Store; queue: ReviewQueue } | null = null;
function queueOf(from: Store): ReviewQueue {
  if (made?.from !== from) made = { from, queue: reviewQueue(from) };
  return made.queue;
}

/** What To review lists. */
export const useReviewQueue = (): ReviewQueue => useReviewStates(queueOf);

/** The same, outside of React. */
export const reviewQueueNow = (): ReviewQueue => queueOf(useReviewStates.getState());

/** The upload behind a share link, for opening its clip editor; `null` for a link SteamReplay did not upload. */
export function useClipEntry(url: string | null | undefined): QueueEntry | null {
  const server = useConnectedServer();
  return useReviewStates((s) => (url ? entryOfUrl(queueOf(s), url, server) : null));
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
  const connection = useFireshare((s) => s.connection);
  const seq = useExports((s) => s.recentSeq);
  useEffect(() => {
    void refreshReviewStates();
    return stopReviewPolling;
  }, [server, connection, seq]);
}
