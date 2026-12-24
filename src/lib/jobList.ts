// The Jobs panel's list, joined from everything the app makes or sends and the recent exports. The
// rail icon and the status bar take their numbers from it too, so they can't disagree.

import type { RecentEntry_Serialize as RecentEntry } from "../bindings";
import type { Job } from "../state/exports";
import type { FailedJob, GagJob, InFlight } from "../state/highlights";
import { clipName, clipRangeText, type KnownClip } from "./clipName";
import { couldNot, type Deed } from "./failure";

export type JobSources = {
  /** The export queue in its order, with this session's ended jobs. */
  queue: readonly Job[];
  /** Highlights being saved or uploaded. */
  highlights: readonly InFlight[];
  /** Gag videos being made or uploaded. */
  gags: readonly GagJob[];
  /** The highlight and gag video jobs that failed. */
  failed: readonly FailedJob[];
  /** The Clip ledger's recent exports. */
  recent: readonly RecentEntry[];
};

/** What an entry stands for. `clip`: the recent export of the queue job's file, once it is read. */
export type JobSource =
  | { kind: "queue"; job: Job; clip: RecentEntry | null }
  | { kind: "highlight"; job: InFlight }
  | { kind: "gag"; job: GagJob }
  | { kind: "failed"; job: FailedJob }
  | { kind: "recent"; clip: RecentEntry };

export type JobEntry = {
  /** The same from the start of a job to its end. */
  key: string;
  state: "running" | "waiting" | "done" | "failed" | "cancelled";
  title: string;
  /** The range in its recording of a clip that has a title or name, or `null`: a clip without one is titled by its range. */
  range: string | null;
  /** How far a running job is through its step (0..1), else 0. */
  fraction: number;
  /** The clip an export wrote or an upload sends, or `null`. */
  file: string | null;
  /** The file is gone, or its drive isn't connected. */
  missing: boolean;
  /** Why it failed, as a sentence without the title, and what Copy adds to it; `null` unless it did. */
  failure: { message: string; details: string | undefined } | null;
  source: JobSource;
};

export type JobList = {
  /** The running jobs, then the waiting ones in the order they will run. */
  active: JobEntry[];
  /** What ended, the newest first. */
  finished: JobEntry[];
  running: number;
  waiting: number;
  failed: number;
};

export const isActive = (j: Job) => j.status.kind === "queued" || j.status.kind === "running";

/** The file the row of this job stands for, or `null` while it has none. */
export function fileOfJob({ status, path }: Job): string | null {
  switch (status.kind) {
    case "done":
      return status.path;
    case "failed":
      return status.path ?? path;
    case "running":
      return status.file ?? path;
    case "cancelled":
      return status.path ?? path;
    case "queued":
      return path;
  }
}

/** What a job of the queue that failed could not do: a file is there once its export worked. */
export const deedOfJob = (job: Job): Deed => (fileOfJob(job) === null ? "export" : "upload");

/** What a highlight or gag video job that failed could not do. */
export function deedOfFailed(job: Pick<FailedJob, "kind"> & { make?: boolean }): Deed {
  if (job.kind === "gag") return job.make ? "make the video" : "upload the video";
  return job.kind === "approve" ? "save the clip" : "upload";
}

const failureOf = (deed: Deed, { message, details }: { message: string; details?: string }) => ({ message: couldNot(deed, null, message), details });

/** The job that says most about `file`: one under way, else the one that ended last. */
export function jobOfFile(jobs: readonly Job[], file: string): Job | null {
  const its = jobs.filter((j) => fileOfJob(j) === file);
  return its.find(isActive) ?? its.reduce<Job | null>((last, j) => (last && (last.endedAt ?? 0) > (j.endedAt ?? 0) ? last : j), null);
}

/** What a row calls its clip, among those of other recordings. */
function titled(clip: KnownClip): Pick<JobEntry, "title" | "range"> {
  const title = clipName(clip, { withGame: true });
  const range = clipRangeText(clip);
  return { title, range: range !== null && title.startsWith(range) ? null : range };
}

const QUEUE_STATE = { queued: "waiting", running: "running", done: "done", failed: "failed", cancelled: "cancelled" } as const;

function queueEntry(job: Job, recent: ReadonlyMap<string, RecentEntry>): JobEntry {
  const file = fileOfJob(job);
  const clip = (file !== null && recent.get(file)) || null;
  return {
    key: job.jobId,
    state: QUEUE_STATE[job.status.kind],
    ...titled({ job, logged: clip?.entry }),
    fraction: job.status.kind === "running" ? job.status.fraction : 0,
    file,
    missing: clip !== null && !clip.exists,
    failure: job.status.kind === "failed" ? failureOf(deedOfJob(job), job.status) : null,
    source: { kind: "queue", job, clip },
  };
}

/** Joins them, each clip once: by a job under way, else by the job that ended last, else by its recent export. */
export function joinJobs({ queue, highlights, gags, failed, recent }: JobSources): JobList {
  const recentByFile = new Map(recent.map((clip) => [clip.entry.path, clip]));
  const noFile = { range: null, file: null, missing: false, failure: null };

  const queued = queue.filter(isActive).map((job) => queueEntry(job, recentByFile));
  const running: JobEntry[] = [
    ...queued.filter((e) => e.state === "running"),
    ...highlights.map((job): JobEntry => ({ key: job.jobId, state: "running", title: job.title, fraction: job.fraction, ...noFile, source: { kind: "highlight", job } })),
    ...gags.map((job): JobEntry => ({ key: job.jobId, state: "running", title: job.title, fraction: job.fraction, ...noFile, source: { kind: "gag", job } })),
  ];
  const waiting = queued.filter((e) => e.state === "waiting");
  const active = [...running, ...waiting];

  const inQueue = new Set(queue.map(fileOfJob));
  // The newest first; of those that ended at the same time, the first here.
  const ended: { at: number; entry: JobEntry }[] = [
    ...queue.filter((j) => !isActive(j)).reverse().map((job) => ({ at: job.endedAt ?? 0, entry: queueEntry(job, recentByFile) })),
    ...failed.map((job) => ({ at: job.endedAt, entry: { key: job.jobId, state: "failed" as const, title: job.title, fraction: 0, ...noFile, failure: failureOf(deedOfFailed(job), job), source: { kind: "failed" as const, job } } })),
    ...recent.filter((clip) => !inQueue.has(clip.entry.path)).map((clip) => {
      const file = clip.entry.path;
      const entry: JobEntry = { key: file, state: "done", ...titled({ logged: clip.entry }), fraction: 0, file, missing: !clip.exists, failure: null, source: { kind: "recent", clip } };
      return { at: new Date(clip.entry.finishedAt).getTime() || 0, entry };
    }),
  ];
  ended.sort((a, b) => b.at - a.at);
  const listed = new Set(active.flatMap((e) => e.file ?? []));
  const finished = ended.flatMap(({ entry }) => {
    if (entry.file === null) return entry;
    if (listed.has(entry.file)) return [];
    listed.add(entry.file);
    return entry;
  });

  return { active, finished, running: running.length, waiting: waiting.length, failed: finished.filter((e) => e.state === "failed").length };
}
