import { useEffect } from "react";
import { Channel } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { commands, type Progress } from "../bindings";
import { told, type Told } from "../lib/failure";
import { unwrap } from "../lib/ipc";
import { nextClip, type QueueEntry } from "../lib/reviewQueue";
import { useClipEditor } from "./clipEditor";
import { fireshareCall, isElsewhere, useFireshare } from "./fireshare";
import { useReviewQueue, useReviewStates } from "./reviewStates";

/** How far the download of a clip's video is; `file` is where it is once it is whole. */
type Download = { kind: "downloading"; fraction: number | null } | { kind: "here"; file: string } | ({ kind: "failed" } & Told);

/** What the clip editor has to play. `missing`: no file on this PC, and this Fireshare can't send one. */
export type ClipVideo = Download | { kind: "missing" };

type Store = {
  /** Of the open clip and the one fetched ahead, by video id. */
  downloads: ReadonlyMap<string, Download>;
  /** The open clip's file on this PC, if it turned out to be gone. */
  gone: string | null;
};

export const useClipDownloads = create<Store>(() => ({ downloads: new Map(), gone: null }));

/** The open clip and the one Next clip would open; `possible`: this Fireshare lets a token download them. */
let clips: { open: QueueEntry | null; next: QueueEntry | null; possible: boolean } = { open: null, next: null, possible: false };
/** The downloads that may still report, by video id. One that was dropped and asked for again is another. */
const runs = new Map<string, object>();
/** What Rust was last told to need, and when it knows. */
let needed = "";
let known: Promise<unknown> = Promise.resolve();

const isOnThisPc = (entry: QueueEntry, gone: string | null): entry is QueueEntry & { clipPath: string } => entry.clipPath !== null && entry.clipPath !== gone;

/** The video of `entry` as it stands. */
export function clipVideo({ downloads, gone }: Store, entry: QueueEntry, possible: boolean): ClipVideo {
  if (isOnThisPc(entry, gone)) return { kind: "here", file: entry.clipPath };
  const download = downloads.get(entry.videoId);
  // One that is here plays on, whatever has become of the connection.
  if (download && (possible || download.kind === "here")) return download;
  return possible ? STARTING : { kind: "missing" };
}
const STARTING: Download = { kind: "downloading", fraction: null };

function setDownload(videoId: string, download: Download | null) {
  const downloads = new Map(useClipDownloads.getState().downloads);
  if (download) downloads.set(videoId, download);
  else downloads.delete(videoId);
  useClipDownloads.setState({ downloads });
}

/**
 * Downloads what the clip editor needs: the video of `open`, then that of `next`, unless it is on this PC.
 * What runs or is there already for either is kept, downloads of any other clip stop. A failed one
 * is tried again when its clip is opened, or by `retryDownload`.
 */
export function needClips(open: QueueEntry | null, next: QueueEntry | null, possible: boolean) {
  if (open?.videoId !== clips.open?.videoId) {
    useClipDownloads.setState({ gone: null });
    if (open && useClipDownloads.getState().downloads.get(open.videoId)?.kind === "failed") setDownload(open.videoId, null);
  }
  clips = { open, next, possible };
  update();
}

/** Downloads the open clip's video again after it failed; it goes on where it stopped. */
export function retryDownload(videoId: string) {
  setDownload(videoId, null);
  update();
}

/** The file that should play isn't there: the open clip's own is downloaded then. */
export function clipFileGone(file: string) {
  const { open } = clips;
  if (!open) return;
  if (open.clipPath === file) {
    useClipDownloads.setState({ gone: file });
    update();
  } else if (useClipDownloads.getState().downloads.get(open.videoId)?.kind === "here") {
    setDownload(open.videoId, { kind: "failed", message: "The downloaded video is gone from the cache.", details: file });
  }
}

/** Starts and drops downloads until they fit `clips`. */
function update() {
  const { open, next, possible } = clips;
  const state = useClipDownloads.getState();
  const mine = open && possible && !isOnThisPc(open, state.gone) ? open.videoId : null;
  // One at a time: the open clip's own video comes first.
  const isHere = open !== null && clipVideo(state, open, possible).kind === "here";
  const ahead = possible && isHere && next && next.clipPath === null ? next.videoId : null;
  const wanted = [mine, ahead];

  // Naming a clip lets its download run and keeps its file in the cache.
  const openName = open && (possible || clipVideo(state, open, possible).kind === "here") ? open.videoId : null;
  const now = JSON.stringify([openName, ahead]);
  if (now !== needed) {
    needed = now;
    // One call after the other, so that the last one counts.
    known = known.then(() => commands.needReviewClips(openName, ahead)).catch((e: unknown) => console.warn("need clips", e));
  }
  for (const id of useClipDownloads.getState().downloads.keys()) {
    if (wanted.includes(id) || (id === openName && useClipDownloads.getState().downloads.get(id)?.kind === "here")) continue;
    runs.delete(id);
    setDownload(id, null);
  }
  for (const id of wanted) if (id && !useClipDownloads.getState().downloads.has(id)) void download(id);
}

async function download(videoId: string) {
  const run = {};
  runs.set(videoId, run);
  /** Not once it was dropped or has ended: progress can arrive after the end. */
  const report = (d: Download) => {
    if (runs.get(videoId) !== run) return;
    if (d.kind !== "downloading") runs.delete(videoId);
    setDownload(videoId, d);
  };
  report(STARTING);
  const progress = new Channel<Progress>();
  progress.onmessage = ({ fraction }) => report({ kind: "downloading", fraction });
  try {
    await known;
    if (runs.get(videoId) !== run) return;
    const reply = await commands.downloadReviewClip(videoId, progress);
    // Nobody asked for the clip ahead, so nothing tells when it fails, the status bar neither. By now it may be open.
    const answer = Promise.resolve(reply);
    report({ kind: "here", file: await (clips.open?.videoId === videoId ? fireshareCall(answer) : unwrap(answer)) });
  } catch (e) {
    if (runs.get(videoId) === run) console.warn(`download of clip ${videoId}`, e);
    report({ kind: "failed", ...told(e) });
  }
  update();
}

/** The open clip's video in the clip editor. How far its download is is left to `useDownloadFraction`, so that not the whole editor follows it. */
export function useClipVideo(entry: QueueEntry): ClipVideo {
  const possible = useCanDownload(entry);
  return useClipDownloads(
    useShallow((s) => {
      const video = clipVideo(s, entry, possible);
      return video.kind === "downloading" ? STARTING : video;
    }),
  );
}

/** How much of the clip's video has arrived, 0–1; `null` until that is known. */
export const useDownloadFraction = (videoId: string) =>
  useClipDownloads((s) => {
    const d = s.downloads.get(videoId);
    return d?.kind === "downloading" ? d.fraction : null;
  });

/**
 * Whether the video of `entry` can be asked for: of the connected server, and not an older one, which refuses a
 * token the video as it refuses it the queue, which would look like a bad token.
 */
function useCanDownload(entry: QueueEntry | null): boolean {
  const reads = useReviewStates((s) => s.waiting !== null);
  const elsewhere = useFireshare((s) => entry !== null && isElsewhere(entry.url, s.config));
  return reads && !elsewhere;
}

/** Downloads the video of the open clip, and the one Next clip would open. Mounted once, with the app. */
export function useClipDownloading() {
  const open = useClipEditor((s) => s.entry);
  const queue = useReviewQueue();
  const possible = useCanDownload(open);
  useEffect(() => needClips(open, open && nextClip(queue, open), possible), [open, queue, possible]);
}
