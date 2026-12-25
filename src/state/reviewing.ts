// Who is reviewing which clip. The clip open in the clip editor is reported to Fireshare, so that the
// others leave it alone, and its answers name those who have it open, too. It is information, not a
// lock: a report that fails is only tried again with the next one. `clipEditor.ts` calls this.

import { create } from "zustand";
import { commands } from "../bindings";
import { unwrap } from "../lib/ipc";
import type { QueueEntry } from "../lib/reviewQueue";
import { videoIdOf } from "../lib/reviewState";
import { useFireshare } from "./fireshare";
import { keepPolling, noteReviewing, useReviewStates } from "./reviewStates";

/** How often the report of the open clip is renewed. Fireshare counts one for 2 minutes. */
export const RENEW_MS = 30_000;

/** How long quitting waits for the open clip to be withdrawn (ms). Fireshare forgets it by itself, only later. */
const QUIT_MS = 2_000;

/** Who else has the open clip open, as of the last report. */
export const useReviewing = create<{ others: readonly string[] }>(() => ({ others: [] }));

// The names one server or account was told go with it.
useFireshare.subscribe((s, before) => {
  if (s.connection !== before.connection) useReviewing.setState({ others: [] });
});

/** Whether the connected Fireshare has the clip and takes reports; one that lets a token read the queue does. */
export function takesReports({ url }: QueueEntry): boolean {
  const { waiting, server } = useReviewStates.getState();
  return waiting !== null && videoIdOf(url, server) !== null;
}

/** The last report or withdrawal of each clip, until it is answered. */
const underWay = new Map<string, Promise<unknown>>();

/** Calls Fireshare about a clip after the call before was answered: one that arrives late would undo the newer one. */
function inTurn<T>(videoId: string, call: () => Promise<T>): Promise<T> {
  const mine = (underWay.get(videoId) ?? Promise.resolve()).then(call);
  const end = mine
    .catch(() => undefined)
    .then(() => {
      if (underWay.get(videoId) === end) underWay.delete(videoId);
    });
  underWay.set(videoId, end);
  return mine;
}

// `unwrap` instead of `fireshareCall`: a failed report is no news about the connection to show.
async function report(videoId: string, onlyIfFree: boolean): Promise<string[]> {
  const others = await unwrap(commands.fireshareReportReviewing(videoId, onlyIfFree));
  noteReviewing(videoId, others);
  return others;
}

const leave = (videoId: string) => unwrap(commands.fireshareLeaveReviewing(videoId)).catch((e: unknown) => console.warn("leave the clip", e));

/** What came of claiming a clip: it is reported; others have it, so it isn't; or Fireshare didn't say. */
export type Claim = "reported" | "unknown" | { takenBy: readonly string[] };

/**
 * Reports a clip that is about to open, unless others have it open. If Fireshare doesn't answer, the list
 * says who has it. The report is withdrawn at once if the clip isn't `wanted` any more by then.
 */
export function claimClip({ videoId, reviewing }: QueueEntry, wanted: () => boolean): Promise<Claim> {
  return inTurn(videoId, async () => {
    try {
      const takenBy = await report(videoId, true);
      if (takenBy.length > 0) return { takenBy };
      if (!wanted()) await leave(videoId);
      return "reported";
    } catch (e) {
      console.warn("report the clip", e);
      return reviewing.length > 0 ? { takenBy: reviewing } : "unknown";
    }
  });
}

/** Withdraws the report of a clip: it was claimed, but doesn't open, or it closes. */
export function withdrawClip({ videoId }: Pick<QueueEntry, "videoId">) {
  void inTurn(videoId, () => leave(videoId));
}

/** The open clip, while it is reported. */
let open: { entry: QueueEntry; stop: () => void } | null = null;

/** Reports `entry`, which is open from now on, until `stopReporting`; `claim` is what claiming it came to. */
export function startReporting(entry: QueueEntry, claim: Claim) {
  stopReporting();
  const timer = setInterval(() => void renew(entry), RENEW_MS);
  // Next clip has to know who has which clip, also while the list is out of sight.
  const stopPolling = takesReports(entry) ? keepPolling() : () => {};
  open = {
    entry,
    stop: () => {
      clearInterval(timer);
      stopPolling();
    },
  };
  if (typeof claim === "object") void renew(entry);
}

/** The open clip closes, or gives way to another: it is withdrawn. */
export function stopReporting() {
  if (!open) return;
  const { entry, stop } = open;
  open = null;
  stop();
  useReviewing.setState({ others: [] });
  if (takesReports(entry)) withdrawClip(entry);
}

export const isReporting = () => open !== null;

/** Reports `entry` again at once, if its report was stopped although it stays open. */
export function resumeReporting(entry: QueueEntry) {
  if (open) return;
  startReporting(entry, "unknown");
  void renew(entry);
}

async function renew(entry: QueueEntry) {
  const isOpen = () => open?.entry.videoId === entry.videoId;
  if (!takesReports(entry)) return;
  const { connection } = useFireshare.getState();
  try {
    const others = await inTurn(entry.videoId, async () => (isOpen() ? report(entry.videoId, false) : null));
    if (others && isOpen() && connection === useFireshare.getState().connection) useReviewing.setState({ others });
  } catch (e) {
    console.warn("report the clip", e);
  }
}

/** Resolves once Fireshare has every report and withdrawal, or after a moment, if it doesn't answer. For quitting. */
export async function reportsSettled(): Promise<void> {
  await Promise.race([Promise.all(underWay.values()), new Promise((r) => setTimeout(r, QUIT_MS))]);
}
