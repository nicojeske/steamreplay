import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportResult, JobEvent, EncodeOpts, UploadMeta } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({
  runExportJob: vi.fn(),
  cancelJob: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));

import { clipOfJob, requestUpload, useExports, type ExportSpec } from "./exports";
import { useFireshare } from "./fireshare";
import { useToasts } from "./toasts";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A queue job the store started: its arguments, its events channel, and how to end it. */
type Run = { args: unknown[]; send: (e: JobEvent) => void; end: (e: JobEnd) => void };
let runs: Run[] = [];

const opts: EncodeOpts = { codec: "hevc", maxHeight: null, fps: null, crop16x9: false, target: { kind: "crf", q: 22 } };
const spec: ExportSpec = { sessionId: "rec", segments: [{ startS: 1, endS: 8 }], name: "ace", dir: null, opts, preset: "original" };
const meta: UploadMeta = { title: "Ace", gameId: 2, tagIds: [1], folder: null };
const result: ExportResult = { path: "/videos/ace.mp4", actualInS: 0, actualOutS: 9, segments: [{ startS: 0, endS: 9 }], sizeBytes: 10, encoder: "copy", fellBack: false };
const URL = "https://clips.example.com/w/abc";

const enqueue = (over: Partial<Parameters<ReturnType<typeof useExports.getState>["enqueue"]>[0]> = {}) =>
  useExports.getState().enqueue({
    gameName: "Deadlock",
    export: spec,
    path: null,
    upload: null,
    defaultTitle: "Deadlock",
    label: "Original quality",
    ...over,
  });
const status = (i = 0) => useExports.getState().jobs[i].status;
const toastTexts = () => useToasts.getState().toasts.map((t) => t.text);

beforeEach(() => {
  runs = [];
  mocks.runExportJob.mockReset();
  mocks.cancelJob.mockReset();
  mocks.runExportJob.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => {
        const events = args[args.length - 1] as { onmessage: (e: JobEvent) => void };
        runs.push({ args, send: (e) => events.onmessage(e), end: (e) => resolve({ status: "ok", data: e }) });
      }),
  );
  useExports.setState({ jobs: [], recentSeq: 0 });
  useFireshare.setState({ config: { url: "https://clips.example.com", hasToken: true } });
  useToasts.setState({ toasts: [] });
});

describe("the export queue runs each job as one job and shows its events", () => {
  it("asks for an export then upload in one job", () => {
    enqueue({ upload: meta });
    const [run] = runs;
    expect(run.args.slice(0, 2)).toEqual([
      { export: { id: "rec", segments: [{ startS: 1, endS: 8 }], name: "ace", dir: null, opts, preset: "original" }, path: null, recording: null, upload: meta },
      useExports.getState().jobs[0].jobId,
    ]);
  });

  it("asks for the segments of a selection with cuts, and its range", () => {
    const segments = [
      { startS: 1, endS: 3 },
      { startS: 5, endS: 8 },
    ];
    enqueue({ export: { ...spec, segments } });
    expect(runs[0].args[0]).toMatchObject({ export: { segments } });
  });

  it("shows exporting, then uploading once the clip is logged, then done with the link", async () => {
    enqueue({ upload: meta });
    const [run] = runs;
    run.send({ kind: "running", phase: "export", fraction: 0.5 });
    expect(status()).toEqual({ kind: "running", phase: "export", fraction: 0.5 });
    run.send({ kind: "running", phase: "upload", fraction: 0.1 });
    expect(status()).toEqual({ kind: "running", phase: "upload", fraction: 0.1 });
    // The export is in the Clip ledger now: Recent exports and the timeline read it again.
    expect(useExports.getState().recentSeq).toBe(1);
    const upload = { videoId: "abc", url: URL, duplicate: false };
    run.end({ kind: "done", record: null, export: result, upload });
    await flush();
    expect(status()).toEqual({ kind: "done", path: result.path, result, upload });
    expect(toastTexts()).toEqual(["Uploaded ace.mp4. Fireshare shows it once it has processed it (seconds to a minute)."]);
  });

  it("finishes an export-only job with Show in folder and Upload to Fireshare", async () => {
    enqueue();
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    expect(status()).toEqual({ kind: "done", path: result.path, result, upload: null });
    expect(useToasts.getState().toasts[0]).toMatchObject({ text: "Exported ace.mp4" });
    expect(useToasts.getState().toasts[0].actions?.map((a) => a.label)).toEqual(["Show in folder", "Upload to Fireshare"]);
    expect(useExports.getState().recentSeq).toBeGreaterThan(0);
  });

  it("reloads Recent only when a clip was written or a link attached", async () => {
    enqueue();
    runs[0].end({ kind: "cancelled" });
    await flush();
    enqueue();
    runs[1].end({ kind: "failed", phase: "export", error: { kind: "io", message: "disk full" }, path: null });
    await flush();
    expect(useExports.getState().recentSeq).toBe(0);
  });

  it("uploads a file alone, with the recording it came from", async () => {
    enqueue({ export: null, path: "/videos/old.mp4", clip: { recording: "rec", segments: spec.segments }, upload: meta, label: "Upload" });
    expect(runs[0].args[0]).toEqual({ export: null, path: "/videos/old.mp4", recording: "rec", upload: meta });
    expect(status()).toEqual({ kind: "running", phase: "upload", fraction: 0 });
    runs[0].end({ kind: "done", record: null, export: null, upload: { videoId: "abc", url: URL, duplicate: true } });
    await flush();
    expect(status()).toMatchObject({ kind: "done", path: "/videos/old.mp4", result: null });
    expect(toastTexts()).toEqual(["old.mp4 is already on Fireshare"]);
  });

  it("keeps the exported file for Retry when the upload failed", async () => {
    enqueue({ upload: meta });
    runs[0].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "refused" }, path: result.path });
    await flush();
    expect(status()).toEqual({ kind: "failed", message: "fireshare: refused", path: result.path });
    expect(toastTexts()).toEqual(["fireshare: refused"]);
  });

  it("cancels a running job through its job id and shows it cancelled", async () => {
    enqueue();
    const { jobId } = useExports.getState().jobs[0];
    useExports.getState().cancel(jobId);
    expect(mocks.cancelJob).toHaveBeenCalledWith(jobId);
    runs[0].end({ kind: "cancelled" });
    await flush();
    expect(status()).toEqual({ kind: "cancelled" });
    expect(toastTexts()).toEqual([]);
  });

  it("runs one job at a time", async () => {
    enqueue();
    enqueue();
    expect(runs).toHaveLength(1);
    expect(status(1)).toEqual({ kind: "queued" });
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    expect(runs).toHaveLength(2);
    expect(status(1)).toMatchObject({ kind: "running", phase: "export" });
  });
});

describe("the upload dialog is told what the file plays", () => {
  const clip = { recording: "rec", segments: [{ startS: 1, endS: 8 }] };
  const request = () => useFireshare.getState().request;

  beforeEach(() => useFireshare.setState({ request: null }));

  it("for an existing file, and the upload job keeps it for a retry", async () => {
    requestUpload("/videos/old.mp4", "Deadlock", "Old clip", clip);
    expect(request()).toMatchObject({ gameName: "Deadlock", defaultTitle: "Old clip", submitLabel: "Upload", clip, isNewExport: false });
    request()!.onSubmit(meta);
    expect(runs[0].args[0]).toEqual({ export: null, path: "/videos/old.mp4", recording: "rec", upload: meta });
    runs[0].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "refused" }, path: "/videos/old.mp4" });
    await flush();
    expect(clipOfJob(useExports.getState().jobs[0])).toEqual(clip);
  });

  it("not at all for a file whose range isn't known", () => {
    requestUpload("/videos/old.mp4", "Deadlock", "Old clip", null);
    expect(request()?.clip).toBeNull();
    request()!.onSubmit(meta);
    expect(runs[0].args[0]).toMatchObject({ recording: null });
  });

  it("from the toast of a finished export", async () => {
    enqueue();
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    useToasts.getState().toasts[0].actions?.find((a) => a.label === "Upload to Fireshare")?.run();
    expect(request()).toMatchObject({ clip: { recording: "rec", segments: spec.segments }, isNewExport: false });
  });
});

describe("a failed export", () => {
  const failed = (over: Partial<Extract<JobEnd, { kind: "failed" }>> = {}): JobEnd => ({
    kind: "failed",
    phase: "export",
    error: { kind: "io", message: "The export folder /videos is not there." },
    path: null,
    ...over,
  });
  const fail = async (i = 0, over?: Parameters<typeof failed>[0]) => {
    runs[i].end(failed(over));
    await flush();
  };
  const retry = () => useExports.getState().retry(useExports.getState().jobs[0].jobId);

  it("shows the plain message as it is, with Retry", async () => {
    enqueue();
    await fail();
    expect(status()).toEqual({ kind: "failed", message: "The export folder /videos is not there.", path: null });
    expect(toastTexts()).toEqual(["The export folder /videos is not there."]);
    expect(useToasts.getState().toasts[0].actions?.map((a) => a.label)).toEqual(["Retry"]);
  });

  it("runs the same job again, once", async () => {
    enqueue({ upload: meta });
    await fail();
    const action = useToasts.getState().toasts[0].actions![0];
    action.run();
    action.run();
    retry();
    expect(runs).toHaveLength(2);
    expect(runs[1].args.slice(0, 2)).toEqual(runs[0].args.slice(0, 2));
    expect(useExports.getState().jobs).toHaveLength(1);
    expect(status()).toEqual({ kind: "running", phase: "export", fraction: 0 });
  });

  it("waits its turn when another job runs", async () => {
    enqueue();
    enqueue();
    await fail();
    retry();
    expect(status(0)).toEqual({ kind: "queued" });
    expect(runs).toHaveLength(2);
  });

  it("is not run again once cleared", async () => {
    enqueue();
    await fail();
    const action = useToasts.getState().toasts[0].actions![0];
    useExports.getState().clearFinished();
    action.run();
    expect(runs).toHaveLength(1);
    expect(useExports.getState().jobs).toEqual([]);
  });

  it("leaves a failed upload to its own retry, which doesn't export again", async () => {
    enqueue({ upload: meta });
    await fail(0, { phase: "upload", error: { kind: "fireshare", message: "refused" }, path: result.path });
    expect(useToasts.getState().toasts[0].actions).toBeUndefined();
    retry();
    expect(runs).toHaveLength(1);
  });
});
