import { create } from "zustand";
import {
  commands,
  type ExportJobRequest,
  type ExportPreset,
  type ExportRequest,
  type ExportResult,
  type EncodeOpts,
  type HighlightRecord,
  type ExportedClip_Serialize as ExportedClip,
  type Segment,
  type UploadMeta,
  type UploadResult,
} from "../bindings";
import type { ClipRange } from "../lib/approvePeople";
import { clippedBy, recordingClips } from "../lib/clipped";
import { clipName } from "../lib/clipName";
import { couldNot, failedTo } from "../lib/failure";
import { fileName } from "../lib/format";
import { Failure, unwrap } from "../lib/ipc";
import { deedOfJob, fileOfJob, isActive } from "../lib/jobList";
import { jobError, runJob } from "../lib/jobs";
import { mixAlone } from "../lib/nightcap";
import { sameExport, sameRequest } from "../lib/sameExport";
import { fireshareJob, isConfigured, useFireshare, type UploadRequest } from "./fireshare";
import { useHighlights } from "./highlights";
import { useRecentExports } from "./recentExports";
import { toast } from "./toasts";
import { movedResult, onVideoMoved, rangeNow, sinceThen } from "./videoStart";

/** The selection of a recording to export. */
export type ExportSpec = {
  sessionId: string;
  /** The video start of the recording that the times of `segments` are of. */
  offsetS: number;
  /** What the clip plays, in time order: one segment, or what the cuts left of the selection. */
  segments: readonly Segment[];
  /** The clip name (file name and title). `null`: the default name. Made unique when the job starts. */
  name: string | null;
  /** `null`: the default export folder. */
  dir: string | null;
  opts: EncodeOpts;
  /** The preset `opts` come from. */
  preset: ExportPreset;
  /** The clip will hold the recording's Tracks: they are separate. */
  hasTracks: boolean;
};

export type JobStatus =
  | { kind: "queued" }
  /** `file`: what an exporting job wrote, once its upload runs. */
  | { kind: "running"; phase: "export" | "upload"; fraction: number; file?: string }
  /** `result` is `null` for an upload-only job. */
  | { kind: "done"; path: string; result: ExportResult | null; upload: UploadResult | null }
  /**
   * `message`: the reason alone, with its technical `details`. `path`: the export worked but the upload
   * failed, so it can be retried.
   */
  | { kind: "failed"; message: string; details?: string; path: string | null }
  /** `path`: the file of a job cancelled during its upload. */
  | { kind: "cancelled"; path?: string };

export type Job = {
  jobId: string;
  gameName: string;
  /** Export this selection; `null` for an upload-only job. */
  export: ExportSpec | null;
  /** Upload this file (upload-only jobs). */
  path: string | null;
  /**
   * What an upload-only job's file plays, when known: its recording's export log gets the link, and
   * a retry guesses the people in it.
   */
  clip?: ClipRange | null;
  /** Upload to Fireshare after the export. */
  upload: UploadMeta | null;
  /** The title the upload dialog suggests. */
  defaultTitle: string;
  /** The preset's name, or "Upload". */
  label: string;
  status: JobStatus;
  /** When it ended last (ms), once it has. */
  endedAt?: number;
};

/** The question before a clipped selection is exported. */
export type ClippedQuestion = {
  /** The clips that have a part of the selection, as `clippedBy` names them. */
  names: readonly string[];
  goOn: () => void;
};

/** An export to queue. */
export type NewExport = Pick<Job, "gameName" | "upload" | "defaultTitle" | "label"> & { export: ExportSpec };

/**
 * Asks to export `job`. `onQueued` once it is queued. `folderReady` checks its folder first and says
 * what is wrong with it; `false` drops the export.
 */
type AskExport = (job: NewExport, onQueued?: () => void, folderReady?: () => Promise<boolean>) => Promise<void>;

type ExportsState = {
  jobs: Job[];
  /** Bumped after each finished export or upload, so the recent list reloads. */
  recentSeq: number;
  /** Adds a job; an upload of a file that a finished row stands for goes on in that row. */
  enqueue: (job: Omit<Job, "jobId" | "status">) => void;
  /** The export that waits for an answer, because its selection is clipped already. */
  clippedQuestion: ClippedQuestion | null;
  /** Answers `clippedQuestion`: the export goes on, or is dropped. */
  answerClipped: (exportAnyway: boolean) => void;
  /**
   * Queues `job`, unless its clip was exported before and the file is still there, or a job is about
   * to write it: then a toast says so, with "Export again" to queue `job` anyway. Else, a clipped
   * selection asks first (`clippedQuestion`).
   */
  exportClip: AskExport;
  /**
   * Opens the upload dialog for `job`, which exports and then uploads; a clip exported before whose
   * file is still there is uploaded as it is. While a job is about to write the clip, a toast says
   * so first; else a clipped selection asks before the dialog. Without a connection the dialog comes
   * before all of that and says so. `onQueued` once the dialog is sent.
   */
  exportAndUpload: AskExport;
  /** What the main export button and Ctrl+E do: `exportAndUpload` while Fireshare is connected, else `exportClip`. */
  exportMain: AskExport;
  cancel: (jobId: string) => void;
  /**
   * Runs a job whose export failed again, unless its clip is there or on the way by now: then the
   * toast of `exportClip`. For one whose upload failed, opens the upload dialog for its file.
   * Nothing for any other job, or one that is gone.
   */
  retry: (jobId: string) => Promise<void>;
  /** Takes an ended job off the list, with the other ended ones of its file. */
  removeFinished: (jobId: string) => void;
  clearFinished: () => void;
};

/** The export of this job failed, so there is no file yet and running it again is safe. */
const exportFailed = (j: Job) => j.status.kind === "failed" && j.status.path === null && j.export !== null;

/** Puts the file itself on the clipboard, for pasting it into a chat or a file manager. `name`: what the clip is called there. */
export async function copyFile(path: string, name: string) {
  try {
    await unwrap(commands.copyFile(path));
    toast.info("Clip copied");
  } catch (e) {
    toast.error(failedTo(`copy “${name}”`, e));
  }
}

/** Shows the exported clip in the system's file manager. */
export async function showInFolder(path: string, name: string) {
  try {
    await unwrap(commands.showInFolder(path));
  } catch (e) {
    toast.error(failedTo(`show “${name}” in its folder`, e));
  }
}

/** What the job's file plays, when known: the job's own selection, or what an upload was given. */
export const clipOfJob = (job: Job): ClipRange | null =>
  job.export
    ? { recording: job.export.sessionId, offsetS: job.export.offsetS, segments: job.export.segments }
    : (job.clip ?? null);

/**
 * Opens the upload dialog for a file; the upload then runs as a job of the queue. `clip`: what the
 * file plays, `null` when the Clip ledger doesn't say. Without a Fireshare setup the dialog shows
 * the way to the settings.
 */
export function requestUpload(path: string, gameName: string, defaultTitle: string, clip: ClipRange | null) {
  useFireshare.getState().openUpload({
    gameName,
    defaultTitle,
    submitLabel: "Upload",
    clip,
    showRange: false,
    onSubmit: (upload) =>
      useExports.getState().enqueue({ gameName, export: null, path, clip, upload, defaultTitle, label: "Upload" }),
  });
}

/**
 * Opens the upload dialog, which says that Fireshare is not connected. If it gets connected while the
 * dialog is still open, the dialog closes and `onConnected` runs.
 */
function sayNotConnected({ gameName, defaultTitle }: NewExport, onConnected: () => void) {
  const request: UploadRequest = { gameName, defaultTitle, submitLabel: "Export & upload", clip: null, showRange: false, onSubmit: () => {} };
  useFireshare.getState().openUpload(request);
  const stop = useFireshare.subscribe((now) => {
    if (now.request === request && !isConfigured(now.config)) return;
    stop();
    if (now.request !== request) return;
    now.closeUpload();
    onConnected();
  });
}

/** What `exportedBefore` found out about the clip `spec` asks for. */
type Before = {
  /** The clip it would write again, or `null`. */
  existing: ExportedClip | null;
  /** The recording's clips in the ledger. */
  logged: readonly ExportedClip[];
  /** The folder of a job that names none. */
  defaultDir: string;
};

/** `spec` with the times that its footage has now: it may have waited in a dialog or a toast. */
const specNow = (spec: ExportSpec): ExportSpec => rangeNow(spec.sessionId, spec);

/** `job` with the times its footage has now, and those of its clip, which were as of `offsetS`. */
function jobNow(job: Job): Job {
  const { export: spec, clip, status } = job;
  const next = { ...job, export: spec && specNow(spec), clip: clip && rangeNow(clip.recording, clip) };
  if (!spec || status.kind !== "done" || !status.result) return next;
  return { ...next, status: { ...status, result: movedResult(status.result, sinceThen(spec.sessionId, spec.offsetS)) } };
}

/** Looks the clip of `spec` up in the Clip ledger; nothing found when that can't be asked. */
async function exportedBefore({ sessionId, offsetS, segments, name, dir, opts, hasTracks }: ExportSpec): Promise<Before> {
  let defaultDir = "";
  try {
    defaultDir = await unwrap(commands.defaultExportDir(sessionId));
    const logged = await unwrap(commands.getLoggedClips(sessionId, offsetS));
    const existing = sameExport(logged, { segments, name, opts, dir: dir ?? defaultDir, hasTracks });
    return { existing, logged: logged.map((r) => r.entry), defaultDir };
  } catch (e) {
    console.warn("could not look for the same export", e);
    return { existing: null, logged: [], defaultDir };
  }
}

/** The highlights of recording `id` while it is the open one and they are read, else `null`. */
function highlightsOf(id: string): readonly HighlightRecord[] | null {
  const { id: open, state } = useHighlights.getState();
  return open === id && state.kind === "ready" ? state.listing.records : null;
}

/** The names of the clips `spec`'s selection is clipped by, else `null`. */
function alreadyClipped(jobs: readonly Job[], { sessionId, segments }: ExportSpec, records: readonly HighlightRecord[], logged: readonly ExportedClip[]) {
  return clippedBy(segments, recordingClips(sessionId, { records, approvals: useHighlights.getState().inFlight, logged, jobs }));
}

/** A queued or running job of `jobs` that writes the clip `spec` asks for. */
function onTheWay(jobs: readonly Job[], spec: ExportSpec, defaultDir: string): boolean {
  const asked = (s: ExportSpec) => ({ segments: s.segments, name: s.name, opts: s.opts, dir: s.dir ?? defaultDir, hasTracks: s.hasTracks });
  return jobs.some(
    (j) => isActive(j) && j.export !== null && j.export.sessionId === spec.sessionId && sameRequest(asked(j.export), asked(spec)),
  );
}

/** Says that the clip is there or on its way; `again` writes it anyway. */
function toastSameExport(spec: ExportSpec, existing: ExportedClip | null, again: () => void) {
  const anyway = { label: "Export again", run: again };
  if (!existing) return toast.info(`${spec.name ?? "This clip"} is already being exported`, [anyway]);
  toast.info(`Already exported as ${fileName(existing.path)}`, [
    { label: "Show in folder", run: () => void showInFolder(existing.path, clipName({ logged: existing })) },
    anyway,
  ]);
}

/** The file an upload-only job of `jobs` goes on with: the finished row that stands for it. */
const rowOfFile = (jobs: readonly Job[], path: string) =>
  jobs.find((j) => !isActive(j) && fileOfJob(j) === path);

function toExportRequest({ sessionId, offsetS, segments, name, dir, opts, preset }: ExportSpec): ExportRequest {
  return { id: sessionId, offsetS, segments: [...segments], name, dir, opts, preset };
}

/** What the Rust job is asked to do for `job`. */
const toRequest = (job: Job): ExportJobRequest => ({
  export: job.export && toExportRequest(job.export),
  path: job.path,
  recording: job.clip?.recording ?? null,
  upload: job.upload,
});

/**
 * The queue of the whole app. Jobs run one after another and keep running when another
 * recording is opened. A job exports, uploads, or exports and then uploads, each as one Rust job
 * whose events the queue shows.
 */
export const useExports = create<ExportsState>((set, get) => {
  const update = (jobId: string, status: JobStatus) =>
    set((s) => ({
      jobs: s.jobs.map((j) => {
        if (j.jobId !== jobId) return j;
        const next = { ...j, status };
        return isActive(next) ? next : { ...next, endedAt: Date.now() };
      }),
    }));

  const bumpRecent = () => set((s) => ({ recentSeq: s.recentSeq + 1 }));

  /** Runs `job` as one Rust job (export, upload, or export then upload) and shows its events. */
  const run = async (job: Job) => {
    const exportSpec = job.export;
    const running = runJob((events) => commands.runExportJob(toRequest(job), job.jobId, events), exportSpec ? "export" : "upload", (e) => {
      const now = get().jobs.find((j) => j.jobId === job.jobId)?.status;
      // The export is done and in the Clip ledger: the recent list and the timeline read it again.
      if (e.phase === "upload" && now?.kind === "running" && now.phase === "export") bumpRecent();
      const file = e.exported ?? (now?.kind === "running" ? now.file : undefined);
      update(job.jobId, { kind: "running", phase: e.phase, fraction: e.fraction, file });
    }, () => void toast.info(mixAlone(clipName({ job }, { withGame: true }))));
    const end = await fireshareJob(running);
    // A Clip was written, or a link attached; a job that did neither (cancelled, a failed export) changes nothing.
    if (end.kind === "done" || (end.kind === "failed" && end.path !== null)) bumpRecent();
    const now = get().jobs.find((j) => j.jobId === job.jobId);
    if (end.kind === "cancelled") {
      update(job.jobId, { kind: "cancelled", path: (now && fileOfJob(now)) ?? undefined });
    } else if (end.kind === "failed") {
      const { message, details } = jobError(end);
      const status = { kind: "failed", message, details, path: end.path ?? job.path } as const;
      update(job.jobId, status);
      const failed = { ...(now ?? job), status };
      const logged = useRecentExports.getState().recent.find((r) => r.entry.path === status.path)?.entry;
      const name = clipName({ job: failed, logged }, { withGame: true });
      toast.jobFailed(job.jobId, new Failure(couldNot(deedOfJob(failed), name, message), details), () => void get().retry(job.jobId));
    } else {
      // Its times are of the start the job was given.
      const result = end.export && exportSpec ? movedResult(end.export, sinceThen(exportSpec.sessionId, exportSpec.offsetS)) : end.export;
      update(job.jobId, { kind: "done", path: end.export?.path ?? job.path ?? "", result, upload: end.upload });
    }
  };

  const pump = () => {
    const { jobs } = get();
    if (jobs.some((j) => j.status.kind === "running")) return;
    const next = jobs.find((j) => j.status.kind === "queued");
    if (!next) return;
    update(next.jobId, { kind: "running", phase: next.export ? "export" : "upload", fraction: 0 });
    void run(next).finally(pump);
  };

  /**
   * `goOn` at once, or on Export anyway when the selection is clipped. One question at a time.
   * `atPress`: the recording's highlights when the export was asked for, in case another one is open now.
   */
  const unlessClipped = (spec: ExportSpec, atPress: readonly HighlightRecord[] | null, logged: readonly ExportedClip[], goOn: () => void) => {
    const records = highlightsOf(spec.sessionId) ?? atPress ?? [];
    const names = alreadyClipped(get().jobs, spec, records, logged);
    if (!names) return goOn();
    if (!get().clippedQuestion) set({ clippedQuestion: { names, goOn } });
  };

  return {
    jobs: [],
    recentSeq: 0,
    clippedQuestion: null,
    answerClipped: (exportAnyway) => {
      const question = get().clippedQuestion;
      set({ clippedQuestion: null });
      if (exportAnyway) question?.goOn();
    },
    enqueue: (job) => {
      const next = jobNow({ ...job, jobId: crypto.randomUUID(), status: { kind: "queued" } });
      set((s) => {
        const row = !job.export && job.path !== null ? rowOfFile(s.jobs, job.path) : undefined;
        if (!row) return { jobs: [...s.jobs, next] };
        // The row keeps its place and what it was exported as.
        const clip = next.clip ?? clipOfJob(row);
        return { jobs: s.jobs.map((j) => (j === row ? { ...next, clip, label: row.label } : j)) };
      });
      pump();
    },
    exportClip: async (job, onQueued, folderReady) => {
      const queue = () => {
        get().enqueue({ ...job, path: null });
        onQueued?.();
      };
      const atPress = highlightsOf(job.export.sessionId);
      if (folderReady && !(await folderReady())) return;
      job = { ...job, export: specNow(job.export) };
      const { existing, logged, defaultDir } = await exportedBefore(job.export);
      // The jobs are read and `job` queued in one go, so of two asked for at once one is queued.
      if (!existing && !onTheWay(get().jobs, job.export, defaultDir)) return unlessClipped(job.export, atPress, logged, queue);
      toastSameExport(job.export, existing, queue);
    },
    exportAndUpload: async (job, onQueued, folderReady) => {
      if (!isConfigured(useFireshare.getState().config))
        return sayNotConnected(job, () => void get().exportAndUpload(job, onQueued, folderReady));
      const atPress = highlightsOf(job.export.sessionId);
      if (folderReady && !(await folderReady())) return;
      job = { ...job, export: specNow(job.export) };
      const { existing, logged, defaultDir } = await exportedBefore(job.export);
      const { gameName, defaultTitle } = job;
      const { sessionId, offsetS, segments } = job.export;
      const clip = { recording: sessionId, offsetS, segments: existing?.segments ?? segments };
      const open = () => useFireshare.getState().openUpload({
        gameName,
        defaultTitle,
        submitLabel: existing ? "Upload" : "Export & upload",
        clip,
        showRange: true,
        onSubmit: (upload) => {
          get().enqueue(
            existing
              ? { gameName, export: null, path: existing.path, clip, upload, defaultTitle, label: "Upload" }
              : { ...job, path: null, upload },
          );
          onQueued?.();
        },
      });
      // The file is there already: no new clip is made, so there is nothing to ask.
      if (existing) return open();
      if (onTheWay(get().jobs, job.export, defaultDir)) toastSameExport(job.export, null, open);
      else unlessClipped(job.export, atPress, logged, open);
    },
    exportMain: (job, ...rest) => {
      const { exportAndUpload, exportClip } = get();
      return (isConfigured(useFireshare.getState().config) ? exportAndUpload : exportClip)(job, ...rest);
    },
    cancel: (jobId) => {
      const job = get().jobs.find((j) => j.jobId === jobId);
      if (job?.status.kind === "queued") update(jobId, { kind: "cancelled" });
      else if (job?.status.kind === "running") void commands.cancelJob(jobId);
    },
    retry: async (jobId) => {
      const retryable = () => get().jobs.find((j) => j.jobId === jobId && exportFailed(j));
      const requeue = () => {
        if (!retryable()) return;
        update(jobId, { kind: "queued" });
        pump();
      };
      const job = get().jobs.find((j) => j.jobId === jobId);
      if (job?.status.kind === "failed" && job.status.path !== null)
        return requestUpload(job.status.path, job.gameName, job.upload?.title ?? job.defaultTitle, clipOfJob(job));
      const spec = retryable()?.export;
      if (!spec) return;
      const { existing, defaultDir } = await exportedBefore(spec);
      // Cleared or run again while the ledger was asked.
      if (!retryable()) return;
      if (!existing && !onTheWay(get().jobs, spec, defaultDir)) return requeue();
      toastSameExport(spec, existing, requeue);
    },
    removeFinished: (jobId) =>
      set((s) => {
        const job = s.jobs.find((j) => j.jobId === jobId && !isActive(j));
        const file = job && fileOfJob(job);
        return { jobs: s.jobs.filter((j) => j !== job && (isActive(j) || !file || fileOfJob(j) !== file)) };
      }),
    clearFinished: () => set((s) => ({ jobs: s.jobs.filter(isActive) })),
  };
});

// Every job of a recording moves with its footage, also one that runs: what it was started with it has in its request.
onVideoMoved((recording) =>
  useExports.setState((s) => ({
    jobs: s.jobs.map((j) => (j.export?.sessionId === recording || j.clip?.recording === recording ? jobNow(j) : j)),
  })),
);
