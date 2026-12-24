import { create } from "zustand";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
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
import { fileName } from "../lib/format";
import { unwrap } from "../lib/ipc";
import { jobError, runJob } from "../lib/jobs";
import { sameExport, sameRequest } from "../lib/sameExport";
import { isConfigured, useFireshare } from "./fireshare";
import { useHighlights } from "./highlights";
import { toast, type ToastAction } from "./toasts";

/** The selection of a recording to export. */
export type ExportSpec = {
  sessionId: string;
  /** What the clip plays, in time order: one segment, or what the cuts left of the selection. */
  segments: readonly Segment[];
  /** The clip name (file name and title). `null`: the default name. Made unique when the job starts. */
  name: string | null;
  /** `null`: the default export folder. */
  dir: string | null;
  opts: EncodeOpts;
  /** The preset `opts` come from. */
  preset: ExportPreset;
};

export type JobStatus =
  | { kind: "queued" }
  /** `file`: what an exporting job wrote, once its upload runs. */
  | { kind: "running"; phase: "export" | "upload"; fraction: number; file?: string }
  /** `result` is `null` for an upload-only job. */
  | { kind: "done"; path: string; result: ExportResult | null; upload: UploadResult | null }
  /** `path`: the export worked but the upload failed, so it can be retried. */
  | { kind: "failed"; message: string; path: string | null }
  | { kind: "cancelled" };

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
};

/** The question before a clipped selection is exported. */
export type ClippedQuestion = {
  /** The clips that have a part of the selection, as `clippedBy` names them. */
  names: readonly string[];
  goOn: () => void;
};

/** An export to queue. */
export type NewExport = Pick<Job, "gameName" | "upload" | "defaultTitle" | "label"> & { export: ExportSpec };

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
   * selection asks first (`clippedQuestion`). `onQueued` once it is queued.
   */
  exportClip: (job: NewExport, onQueued?: () => void) => Promise<void>;
  /**
   * Opens the upload dialog for `job`, which exports and then uploads; a clip exported before whose
   * file is still there is uploaded as it is. While a job is about to write the clip, a toast says
   * so first; else a clipped selection asks before the dialog. `onQueued` once the dialog is sent.
   */
  exportAndUpload: (job: NewExport, onQueued?: () => void) => Promise<void>;
  /** What the main export button and Ctrl+E do: `exportAndUpload` while Fireshare is connected, else `exportClip`. */
  exportMain: (job: NewExport, onQueued?: () => void) => Promise<void>;
  cancel: (jobId: string) => void;
  /**
   * Runs a job whose export failed again, unless its clip is there or on the way by now: then the
   * toast of `exportClip`. Nothing for any other job, or one that is gone.
   */
  retry: (jobId: string) => Promise<void>;
  clearFinished: () => void;
};

export const isActive = (j: Job) => j.status.kind === "queued" || j.status.kind === "running";

/** An export or upload is queued or running. The updater waits for this before it installs. */
export const selectBusy = (s: ExportsState) => s.jobs.some(isActive);

/** The export of this job failed, so there is no file yet and running it again is safe. */
export const canRetry = (j: Job) => j.status.kind === "failed" && j.status.path === null && j.export !== null;

/** The file the row of this job stands for, or `null` while it has none or once it offers none. */
function listedFile({ status, path }: Job): string | null {
  if (status.kind === "done" || status.kind === "failed") return status.path;
  if (status.kind === "cancelled") return null;
  return (status.kind === "running" ? status.file : undefined) ?? path;
}

/** The entries of Recent exports to show under `jobs`: those whose file no job lists. */
export function recentBeside<T extends { entry: { path: string } }>(recent: readonly T[], jobs: readonly Job[]): T[] {
  const listed = new Set(jobs.map(listedFile));
  return recent.filter((r) => !listed.has(r.entry.path));
}

/** "Copy link" and "Open" for a share link. */
export function linkActions(url: string): ToastAction[] {
  return [
    { label: "Copy link", run: () => void copyLink(url) },
    { label: "Open", run: () => void openUrl(url).catch(toast.error) },
  ];
}

export async function copyLink(url: string) {
  try {
    await writeText(url);
    toast.info("Link copied");
  } catch (e) {
    toast.error(e);
  }
}

/** What the job's file plays, when known: the job's own selection, or what an upload was given. */
export const clipOfJob = (job: Job): ClipRange | null =>
  job.export ? { recording: job.export.sessionId, segments: job.export.segments } : (job.clip ?? null);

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

/** What `exportedBefore` found out about the clip `spec` asks for. */
type Before = {
  /** The clip it would write again, or `null`. */
  existing: ExportedClip | null;
  /** The recording's clips in the ledger. */
  logged: readonly ExportedClip[];
  /** The folder of a job that names none. */
  defaultDir: string;
};

/** Looks the clip of `spec` up in the Clip ledger; nothing found when that can't be asked. */
async function exportedBefore({ sessionId, segments, name, dir, opts }: ExportSpec): Promise<Before> {
  let defaultDir = "";
  try {
    defaultDir = await unwrap(commands.defaultExportDir(sessionId));
    const logged = await unwrap(commands.getLoggedClips(sessionId));
    const existing = sameExport(logged, { segments, name, opts, dir: dir ?? defaultDir });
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
  const asked = (s: ExportSpec) => ({ segments: s.segments, name: s.name, opts: s.opts, dir: s.dir ?? defaultDir });
  return jobs.some(
    (j) => isActive(j) && j.export !== null && j.export.sessionId === spec.sessionId && sameRequest(asked(j.export), asked(spec)),
  );
}

/** Says that the clip is there or on its way; `again` writes it anyway. */
function toastSameExport(spec: ExportSpec, existing: ExportedClip | null, again: () => void) {
  const anyway = { label: "Export again", run: again };
  if (!existing) return toast.info(`${spec.name ?? "This clip"} is already being exported`, [anyway]);
  toast.info(`Already exported as ${fileName(existing.path)}`, [
    { label: "Show in folder", run: () => void revealItemInDir(existing.path).catch(toast.error) },
    anyway,
  ]);
}

/** The file an upload-only job of `jobs` goes on with: the finished row that stands for it. */
const rowOfFile = (jobs: readonly Job[], path: string) =>
  jobs.find((j) => !isActive(j) && (listedFile(j) ?? j.path) === path);

function toExportRequest({ sessionId, segments, name, dir, opts, preset }: ExportSpec): ExportRequest {
  return { id: sessionId, segments: [...segments], name, dir, opts, preset };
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
    set((s) => ({ jobs: s.jobs.map((j) => (j.jobId === jobId ? { ...j, status } : j)) }));

  const bumpRecent = () => set((s) => ({ recentSeq: s.recentSeq + 1 }));

  /** Runs `job` as one Rust job (export, upload, or export then upload) and shows its events. */
  const run = async (job: Job) => {
    const exportSpec = job.export;
    const end = await runJob((events) => commands.runExportJob(toRequest(job), job.jobId, events), exportSpec ? "export" : "upload", (e) => {
      const now = get().jobs.find((j) => j.jobId === job.jobId)?.status;
      // The export is done and in the Clip ledger: the recent list and the timeline read it again.
      if (e.phase === "upload" && now?.kind === "running" && now.phase === "export") bumpRecent();
      const file = e.exported ?? (now?.kind === "running" ? now.file : undefined);
      update(job.jobId, { kind: "running", phase: e.phase, fraction: e.fraction, file });
    });
    // A Clip was written, or a link attached; a job that did neither (cancelled, a failed export) changes nothing.
    if (end.kind === "done" || (end.kind === "failed" && end.path !== null)) bumpRecent();
    if (end.kind === "cancelled") {
      update(job.jobId, { kind: "cancelled" });
    } else if (end.kind === "failed") {
      const error = jobError(end);
      update(job.jobId, { kind: "failed", message: error.message, path: end.path });
      const failed = get().jobs.find((j) => j.jobId === job.jobId);
      toast.error(error, failed && canRetry(failed) ? [{ label: "Retry", run: () => void get().retry(job.jobId) }] : undefined);
    } else {
      const path = end.export?.path ?? job.path ?? "";
      const upload = end.upload;
      update(job.jobId, { kind: "done", path, result: end.export, upload });
      if (!upload) {
        const actions: ToastAction[] = [{ label: "Show in folder", run: () => void revealItemInDir(path).catch(toast.error) }];
        if (isConfigured(useFireshare.getState().config)) {
          actions.push({ label: "Upload to Fireshare", run: () => requestUpload(path, job.gameName, job.defaultTitle, clipOfJob(job)) });
        }
        toast.success(`Exported ${fileName(path)}`, actions);
      } else {
        toast.success(
          upload.duplicate
            ? `${fileName(path)} is already on Fireshare`
            : `Uploaded ${fileName(path)}. Fireshare shows it once it has processed it (seconds to a minute).`,
          linkActions(upload.url),
        );
      }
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
      const next: Job = { ...job, jobId: crypto.randomUUID(), status: { kind: "queued" } };
      set((s) => {
        const row = !job.export && job.path !== null ? rowOfFile(s.jobs, job.path) : undefined;
        if (!row) return { jobs: [...s.jobs, next] };
        // The row keeps its place and what it was exported as.
        const clip = job.clip ?? clipOfJob(row);
        return { jobs: s.jobs.map((j) => (j === row ? { ...next, clip, label: row.label } : j)) };
      });
      pump();
    },
    exportClip: async (job, onQueued) => {
      const queue = () => {
        get().enqueue({ ...job, path: null });
        onQueued?.();
      };
      const atPress = highlightsOf(job.export.sessionId);
      const { existing, logged, defaultDir } = await exportedBefore(job.export);
      // The jobs are read and `job` queued in one go, so of two asked for at once one is queued.
      if (!existing && !onTheWay(get().jobs, job.export, defaultDir)) return unlessClipped(job.export, atPress, logged, queue);
      toastSameExport(job.export, existing, queue);
    },
    exportAndUpload: async (job, onQueued) => {
      const atPress = highlightsOf(job.export.sessionId);
      const { existing, logged, defaultDir } = await exportedBefore(job.export);
      const { gameName, defaultTitle } = job;
      const clip = { recording: job.export.sessionId, segments: existing?.segments ?? job.export.segments };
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
    exportMain: (job, onQueued) => {
      const { exportAndUpload, exportClip } = get();
      return (isConfigured(useFireshare.getState().config) ? exportAndUpload : exportClip)(job, onQueued);
    },
    cancel: (jobId) => {
      const job = get().jobs.find((j) => j.jobId === jobId);
      if (job?.status.kind === "queued") update(jobId, { kind: "cancelled" });
      else if (job?.status.kind === "running") void commands.cancelJob(jobId);
    },
    retry: async (jobId) => {
      const retryable = () => get().jobs.find((j) => j.jobId === jobId && canRetry(j));
      const requeue = () => {
        if (!retryable()) return;
        update(jobId, { kind: "queued" });
        pump();
      };
      const spec = retryable()?.export;
      if (!spec) return;
      const { existing, defaultDir } = await exportedBefore(spec);
      // Cleared or run again while the ledger was asked.
      if (!retryable()) return;
      if (!existing && !onTheWay(get().jobs, spec, defaultDir)) return requeue();
      toastSameExport(spec, existing, requeue);
    },
    clearFinished: () => set((s) => ({ jobs: s.jobs.filter(isActive) })),
  };
});
