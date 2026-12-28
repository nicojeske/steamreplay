// Every job of the app as one list: the export queue, highlights being saved or uploaded, gag videos
// and the recent exports. The stores of each run them; the Jobs panel, the rail icon and the updater
// go through here.

import { useEffect, useMemo } from "react";
import { commands, type RecentEntry_Serialize as RecentEntry } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { isActive, joinJobs, type JobEntry, type JobList } from "../lib/jobList";
import { useExports } from "./exports";
import { cancelHighlightJob, clearFailed, retryFailed, useHighlights } from "./highlights";
import { useRecentExports } from "./recentExports";
import { toast, useToasts } from "./toasts";
import { movedClip, onVideoMoved, sinceThen, videoStarts } from "./videoStart";

/** Files on their way out of the recent exports, so that a read meanwhile doesn't bring them back. */
const leaving = new Set<string>();
/** Counts reads; an answer that arrives after a newer read started is dropped. */
let readSeq = 0;

/** `r` with its times moved by `byS`. */
const movedEntry = (r: RecentEntry, byS: number): RecentEntry => ({ ...r, entry: movedClip(r.entry, byS) });

onVideoMoved((recording, byS) =>
  useRecentExports.setState((s) => ({ recent: s.recent.map((r) => (r.recording === recording ? movedEntry(r, byS) : r)) })),
);

export async function loadRecentExports() {
  const seq = ++readSeq;
  try {
    const starts = videoStarts();
    const recent = await unwrap(commands.getRecentExports(starts));
    if (seq !== readSeq) return;
    const shown = recent.filter((r) => !leaving.has(r.entry.path)).map((r) => movedEntry(r, sinceThen(r.recording, starts[r.recording] ?? 0)));
    useRecentExports.setState({ recent: shown, error: null });
  } catch (e) {
    if (seq === readSeq) useRecentExports.setState({ error: errorMessage(e) });
  }
}

/**
 * Reads the recent exports now, whenever an export or upload finishes, and when the window is focused
 * again, as a file may have been deleted or its drive connected. Mounted with the Jobs panel.
 */
export function useLoadRecentExports() {
  const seq = useExports((s) => s.recentSeq);
  useEffect(() => void loadRecentExports(), [seq]);
  useEffect(() => {
    const load = () => void loadRecentExports();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
}

/** Takes `files` off the recent exports for good. They stay in the Clip ledger, and on disk. */
async function hideRecent(files: readonly string[]) {
  if (files.length === 0) return;
  for (const file of files) leaving.add(file);
  useRecentExports.setState((s) => ({ recent: s.recent.filter((r) => !leaving.has(r.entry.path)) }));
  let error: unknown;
  for (const file of files) {
    try {
      await unwrap(commands.removeRecentExport(file));
    } catch (e) {
      error ??= e;
    }
  }
  for (const file of files) leaving.delete(file);
  if (error) toast.error(error);
  await loadRecentExports();
}

/** The list as it is now. */
export function jobList(): JobList {
  const { inFlight, gagJobs, failedJobs } = useHighlights.getState();
  return joinJobs({ queue: useExports.getState().jobs, highlights: inFlight, gags: gagJobs, failed: failedJobs, recent: useRecentExports.getState().recent });
}

export function useJobList(): JobList {
  const queue = useExports((s) => s.jobs);
  const highlights = useHighlights((s) => s.inFlight);
  const gags = useHighlights((s) => s.gagJobs);
  const failed = useHighlights((s) => s.failedJobs);
  const recent = useRecentExports((s) => s.recent);
  return useMemo(() => joinJobs({ queue, highlights, gags, failed, recent }), [queue, highlights, gags, failed, recent]);
}

/** Cancels a running or waiting job. */
export function cancelJob({ key, source }: JobEntry) {
  if (source.kind === "queue") useExports.getState().cancel(key);
  else cancelHighlightJob(key);
}

/** Runs a failed job again, whichever recording is open. */
export function retryJob({ key, source }: JobEntry) {
  if (source.kind === "queue") void useExports.getState().retry(key);
  else void retryFailed(key);
}

/** Takes one finished row off the list for good; its file, mark on the timeline and upload stay. */
export async function removeJob({ key, source, file }: JobEntry) {
  if (source.kind === "queue") useExports.getState().removeFinished(key);
  else if (source.kind === "failed") clearFailed(key);
  if (file !== null) await hideRecent([file]);
}

/** Empties the Finished section for good, as `removeJob` does with each row. */
export async function clearFinishedJobs() {
  const files = jobList().finished.flatMap((e) => e.file ?? []);
  useExports.getState().clearFinished();
  clearFailed();
  await hideRecent(files);
}

/** A job is waiting or running. The updater waits until none is, as its restart would break it off. */
export function jobsUnderWay(): boolean {
  const { inFlight, gagJobs } = useHighlights.getState();
  return inFlight.length > 0 || gagJobs.length > 0 || useExports.getState().jobs.some(isActive);
}

/** Takes away the toasts of jobs that failed and were retried or cleared since, however that was done. */
function dropOldFailures() {
  const { toasts } = useToasts.getState();
  if (!toasts.some((t) => t.jobId !== undefined)) return;
  const failed = new Set(useHighlights.getState().failedJobs.map((j) => j.jobId));
  for (const j of useExports.getState().jobs) if (j.status.kind === "failed") failed.add(j.jobId);
  for (const t of toasts) if (t.jobId !== undefined && !failed.has(t.jobId)) toast.dismiss(t.id);
}
useExports.subscribe(dropOldFailures);
useHighlights.subscribe(dropOldFailures);

/** Resolves once no job is waiting or running. */
export function waitForJobs(): Promise<void> {
  if (!jobsUnderWay()) return Promise.resolve();
  return new Promise((resolve) => {
    const look = () => {
      if (jobsUnderWay()) return;
      for (const stop of subscriptions) stop();
      resolve();
    };
    const subscriptions = [useExports.subscribe(look), useHighlights.subscribe(look)];
  });
}
