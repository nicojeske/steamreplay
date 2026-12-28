import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportedClip_Serialize as ExportedClip, HighlightRecord, ExportResult, JobEvent, EncodeOpts, RecentEntry_Serialize as RecentEntry, UploadMeta } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({
  runExportJob: vi.fn(),
  cancelJob: vi.fn(),
  defaultExportDir: vi.fn(),
  getLoggedClips: vi.fn(),
  copyFile: vi.fn(),
  showInFolder: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));

import { onNameKey } from "../components/inspector/exportKeys";
import { clipOfJob, copyFile, requestUpload, showInFolder, useExports, type ExportSpec } from "./exports";
import { useFireshare } from "./fireshare";
import { useHighlights } from "./highlights";
import { jobList } from "./jobs";
import { useRecentExports } from "./recentExports";
import { useToasts } from "./toasts";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A queue job the store started: its arguments, its events channel, and how to end it. */
type Run = { args: unknown[]; send: (e: JobEvent) => void; end: (e: JobEnd) => void };
let runs: Run[] = [];
/** What the Clip ledger holds of the recording. */
let logged: RecentEntry[] = [];

const opts: EncodeOpts = { codec: "hevc", maxHeight: null, fps: null, crop16x9: false, target: { kind: "crf", q: 22 } };
const spec: ExportSpec = { sessionId: "rec", offsetS: 0, segments: [{ startS: 1, endS: 8 }], name: "ace", dir: null, opts, preset: "original", hasTracks: false };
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
  mocks.defaultExportDir.mockReset().mockResolvedValue({ status: "ok", data: "/videos" });
  logged = [];
  mocks.getLoggedClips.mockReset().mockImplementation(() => Promise.resolve({ status: "ok", data: logged }));
  mocks.runExportJob.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => {
        const events = args[args.length - 1] as { onmessage: (e: JobEvent) => void };
        runs.push({ args, send: (e) => events.onmessage(e), end: (e) => resolve({ status: "ok", data: e }) });
      }),
  );
  useExports.setState({ jobs: [], recentSeq: 0, clippedQuestion: null });
  useFireshare.setState({ config: { url: "https://clips.example.com", hasToken: true } });
  useToasts.setState({ toasts: [] });
  useHighlights.setState({ id: null, state: { kind: "loading" }, inFlight: [] });
});

describe("a clip with the Mix alone, as a Track couldn't be read", () => {
  it("is told, also when that comes after the end", async () => {
    enqueue();
    enqueue({ export: { ...spec, name: "late" } });
    runs[0].send({ kind: "tracksUnreadable" });
    expect(toastTexts()).toEqual(["“ace” has only the Mix, because a Track of the recording couldn't be read."]);
    expect(status().kind).toBe("running");
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    expect(status().kind).toBe("done");
    runs[1].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    runs[1].send({ kind: "tracksUnreadable" });
    expect(toastTexts()[1]).toContain("“late” has only the Mix");
  });
});

describe("Copy file", () => {
  it("copies the file itself and says so", async () => {
    mocks.copyFile.mockReset().mockResolvedValue({ status: "ok", data: null });
    await copyFile("/videos/Grüße aus Köln.mp4", "Grüße aus Köln");
    expect(mocks.copyFile).toHaveBeenCalledWith("/videos/Grüße aus Köln.mp4");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "info", text: "Clip copied" }]);
  });

  it("says why when it could not", async () => {
    mocks.copyFile.mockReset().mockResolvedValue({ status: "error", error: { kind: "io", message: "The clipboard did not take it", details: "no owner" } });
    await copyFile("/videos/ace.mp4", "Ace!");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "error", text: "Could not copy “Ace!”: The clipboard did not take it.", details: "no owner" }]);
  });
});

describe("Show in folder", () => {
  it("asks for the file, and says why when it could not", async () => {
    const error = { kind: "notFound", message: "The file is gone, or its drive is not connected" };
    mocks.showInFolder.mockReset().mockResolvedValueOnce({ status: "ok", data: null }).mockResolvedValue({ status: "error", error });
    await showInFolder("/videos/ace.mp4", "Ace!");
    expect(mocks.showInFolder).toHaveBeenCalledWith("/videos/ace.mp4");
    expect(useToasts.getState().toasts).toEqual([]);
    await showInFolder("/videos/ace.mp4", "Ace!");
    expect(useToasts.getState().toasts).toMatchObject([
      { kind: "error", text: "Could not show “Ace!” in its folder: The file is gone, or its drive is not connected." },
    ]);
  });
});

describe("a job that failed", () => {
  const upload = { title: "Party time" } as UploadMeta;
  const row = () => jobList().finished[0];
  const toasts = () => useToasts.getState().toasts;

  it("says which clip could not be uploaded, and its row the same without the name", async () => {
    enqueue({ export: { ...spec, name: "Party time" }, upload });
    const error = { kind: "serverError", message: "Fireshare had an error (500)", details: "HTTP 500: Traceback" } as const;
    runs[0].end({ kind: "failed", phase: "upload", error, path: "/videos/party.mp4" });
    await flush();
    expect(toasts()).toMatchObject([
      { kind: "error", text: "Could not upload “Party time”: Fireshare had an error (500).", details: "HTTP 500: Traceback" },
    ]);
    expect(row()).toMatchObject({ title: "Party time", failure: { message: "Could not upload: Fireshare had an error (500).", details: "HTTP 500: Traceback" } });
  });

  it("adds the game to the range of a clip without a name", async () => {
    enqueue({ export: { ...spec, name: null } });
    runs[0].end({ kind: "failed", phase: "export", error: { kind: "io", message: "The disk is full." }, path: null });
    await flush();
    expect(toastTexts()).toEqual(["Could not export “0:01–0:08 · Deadlock”: The disk is full."]);
  });

  it("says which clip could not be exported", async () => {
    enqueue({ export: { ...spec, name: "Party time" }, upload });
    runs[0].end({ kind: "failed", phase: "export", error: { kind: "io", message: "The disk is full." }, path: null });
    await flush();
    expect(toastTexts()).toEqual(["Could not export “Party time”: The disk is full."]);
    expect(row().failure).toEqual({ message: "Could not export: The disk is full.", details: undefined });
  });

  it("goes by the name in the Clip ledger when an earlier clip is uploaded without a title", async () => {
    const entry = { path: "/videos/ace.mp4", name: "Ace!", gameName: "Deadlock" } as RecentEntry["entry"];
    useRecentExports.setState({ recent: [{ recording: "rec", entry, exists: true }] });
    enqueue({ export: null, path: "/videos/ace.mp4" });
    runs[0].end({ kind: "failed", phase: "upload", error: { kind: "unreachable", message: "Fireshare can't be reached" }, path: "/videos/ace.mp4" });
    await flush();
    expect(toastTexts()).toEqual(["Could not upload “Ace!”: Fireshare can't be reached."]);
    useRecentExports.setState({ recent: [] });
  });
});

describe("an export without a name", () => {
  it("goes by its range, running and failed alike", async () => {
    enqueue({ export: { ...spec, name: null } });
    expect(jobList().active[0].title).toBe("0:01–0:08 · Deadlock");
    runs[0].end({ kind: "failed", phase: "export", error: { kind: "io", message: "disk full" }, path: null });
    await flush();
    expect(jobList().finished[0].title).toBe("0:01–0:08 · Deadlock");
  });
});

describe("the export queue runs each job as one job and shows its events", () => {
  it("asks for an export then upload in one job", () => {
    enqueue({ upload: meta });
    const [run] = runs;
    expect(run.args.slice(0, 2)).toEqual([
      { export: { id: "rec", offsetS: 0, segments: [{ startS: 1, endS: 8 }], name: "ace", dir: null, opts, preset: "original" }, path: null, recording: null, upload: meta },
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
    expect(toastTexts()).toEqual([]);
  });

  it("finishes an export-only job without a toast, and says when", async () => {
    const before = Date.now();
    enqueue();
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
    expect(status()).toEqual({ kind: "done", path: result.path, result, upload: null });
    expect(toastTexts()).toEqual([]);
    expect(useExports.getState().jobs[0].endedAt).toBeGreaterThanOrEqual(before);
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
    enqueue({ export: null, path: "/videos/old.mp4", clip: { recording: "rec", offsetS: 0, segments: spec.segments }, upload: meta, label: "Upload" });
    expect(runs[0].args[0]).toEqual({ export: null, path: "/videos/old.mp4", recording: "rec", upload: meta });
    expect(status()).toEqual({ kind: "running", phase: "upload", fraction: 0 });
    runs[0].end({ kind: "done", record: null, export: null, upload: { videoId: "abc", url: URL, duplicate: true } });
    await flush();
    expect(status()).toMatchObject({ kind: "done", path: "/videos/old.mp4", result: null });
    expect(toastTexts()).toEqual([]);
  });

  it("keeps the exported file for Retry when the upload failed", async () => {
    enqueue({ upload: meta });
    runs[0].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "refused" }, path: result.path });
    await flush();
    expect(status()).toEqual({ kind: "failed", message: "refused", path: result.path });
    expect(toastTexts()).toEqual(["Could not upload “Ace”: refused."]);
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
  const clip = { recording: "rec", offsetS: 0, segments: [{ startS: 1, endS: 8 }] };
  const request = () => useFireshare.getState().request;

  beforeEach(() => useFireshare.setState({ request: null }));

  it("for an existing file, and the upload job keeps it for a retry", async () => {
    requestUpload("/videos/old.mp4", "Deadlock", "Old clip", clip);
    expect(request()).toMatchObject({ gameName: "Deadlock", defaultTitle: "Old clip", submitLabel: "Upload", clip, showRange: false });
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
  const retry = async () => {
    void useExports.getState().retry(useExports.getState().jobs[0].jobId);
    await flush();
  };

  it("shows the plain message as it is, with Retry", async () => {
    enqueue();
    await fail();
    expect(status()).toEqual({ kind: "failed", message: "The export folder /videos is not there.", path: null });
    expect(toastTexts()).toEqual(["Could not export “ace”: The export folder /videos is not there."]);
    expect(useToasts.getState().toasts[0].actions?.map((a) => a.label)).toEqual(["Retry"]);
  });

  it("runs the same job again, once", async () => {
    enqueue({ upload: meta });
    await fail();
    const action = useToasts.getState().toasts[0].actions![0];
    action.run();
    action.run();
    await retry();
    expect(runs).toHaveLength(2);
    expect(runs[1].args.slice(0, 2)).toEqual(runs[0].args.slice(0, 2));
    expect(useExports.getState().jobs).toHaveLength(1);
    expect(status()).toEqual({ kind: "running", phase: "export", fraction: 0 });
  });

  it("waits its turn when another job runs", async () => {
    enqueue();
    enqueue({ export: { ...spec, name: "other" } });
    await fail();
    await retry();
    expect(status(0)).toEqual({ kind: "queued" });
    expect(runs).toHaveLength(2);
  });

  it("is not run again once cleared", async () => {
    enqueue();
    await fail();
    const action = useToasts.getState().toasts[0].actions![0];
    useExports.getState().clearFinished();
    action.run();
    await flush();
    expect(runs).toHaveLength(1);
    expect(useExports.getState().jobs).toEqual([]);
  });

  it("whose upload failed doesn't export again: Retry opens the upload dialog for its file", async () => {
    useFireshare.setState({ request: null });
    enqueue({ upload: meta });
    await fail(0, { phase: "upload", error: { kind: "fireshare", message: "refused" }, path: result.path });
    useToasts.getState().toasts[0].actions!.find((a) => a.label === "Retry")!.run();
    expect(runs).toHaveLength(1);
    expect(useFireshare.getState().request).toMatchObject({ submitLabel: "Upload", defaultTitle: "Ace", clip: { recording: "rec", offsetS: 0, segments: spec.segments } });
    useFireshare.getState().request!.onSubmit(meta);
    expect(runs[1].args[0]).toEqual({ export: null, path: result.path, recording: "rec", upload: meta });
    expect(useExports.getState().jobs).toHaveLength(1);
  });
});

/** The ledger entry of the clip `spec` asks for, written to `/videos/ace.mp4`. */
const entry: ExportedClip = {
  path: "/videos/ace.mp4",
  name: "ace",
  gameName: "Deadlock",
  inS: 1,
  outS: 8,
  segments: [{ startS: 1, endS: 8 }],
  mode: "precise",
  preset: "original",
  opts,
  hasTracks: false,
  sizeBytes: 10,
  finishedAt: "2026-12-23T10:00:00+01:00",
  removedFromRecent: false,
};
const onDisk = (over: Partial<ExportedClip> = {}, exists = true): RecentEntry => ({ recording: "rec", entry: { ...entry, ...over }, exists });

const clipJob = (over: Partial<ExportSpec> = {}) => ({
  gameName: "Deadlock",
  export: { ...spec, ...over },
  upload: null,
  defaultTitle: "Deadlock",
  label: "Original quality",
});
const exportClip = (over?: Partial<ExportSpec>, onQueued?: () => void) => useExports.getState().exportClip(clipJob(over), onQueued);
const toastAction = (label: string) => useToasts.getState().toasts[0].actions!.find((a) => a.label === label)!;
/** Export anyway, for a selection that is clipped by a clip that isn't the same one. */
const exportAnyway = () => useExports.getState().answerClipped(true);

describe("exporting the same clip again", () => {
  it("doesn't start, and names the file with Show in folder and Export again", async () => {
    logged = [onDisk()];
    const queued = vi.fn();
    await exportClip({}, queued);
    expect(runs).toHaveLength(0);
    expect(useExports.getState().jobs).toEqual([]);
    expect(queued).not.toHaveBeenCalled();
    expect(toastTexts()).toEqual(["Already exported as ace.mp4"]);
    expect(useToasts.getState().toasts[0].actions?.map((a) => a.label)).toEqual(["Show in folder", "Export again"]);
    mocks.showInFolder.mockResolvedValue({ status: "ok", data: null });
    toastAction("Show in folder").run();
    expect(mocks.showInFolder).toHaveBeenCalledWith("/videos/ace.mp4");
  });

  it("exports with Export again, what was asked for when the toast appeared", async () => {
    logged = [onDisk()];
    const queued = vi.fn();
    await exportClip({}, queued);
    // Another recording was opened since, and something else exported.
    logged = [];
    await exportClip({ sessionId: "other", name: null });
    toastAction("Export again").run();
    expect(queued).toHaveBeenCalledTimes(1);
    expect(useExports.getState().jobs[1].export).toEqual(spec);
  });

  const differs: [string, Partial<ExportSpec>][] = [
    ["segments", { segments: [{ startS: 1, endS: 8.5 }] }],
    ["a cut", { segments: [{ startS: 1, endS: 3 }, { startS: 5, endS: 8 }] }],
    ["options", { opts: { ...opts, fps: 30 } }],
    ["the target", { opts: { ...opts, target: { kind: "crf", q: 23 } } }],
    ["name", { name: "ace 2" }],
    ["no name", { name: null }],
    ["folder", { dir: "/videos/other" }],
  ];
  it.each(differs)("exports when only %s differs", async (_, over) => {
    logged = [onDisk()];
    await exportClip(over);
    exportAnyway();
    expect(runs).toHaveLength(1);
    expect(toastTexts()).toEqual([]);
  });

  it("finds a clip logged with Track volumes, whatever they were", async () => {
    logged = [onDisk({ tracks: { game: 0, mic: 100, voice: 100, other: 100 } } as Partial<ExportedClip>)];
    await exportClip();
    expect(runs).toHaveLength(0);
    expect(toastTexts().join()).toContain("Already exported");
  });

  it("counts a clip only when it has Tracks as the new one would", async () => {
    const withTracks = onDisk({ hasTracks: true, path: "/videos/tracks.mp4" });
    // From before clips had Tracks.
    logged = [onDisk()];
    await exportClip({ hasTracks: true });
    exportAnyway();
    logged = [withTracks];
    await exportClip({ hasTracks: false, name: "ace" });
    exportAnyway();
    expect(toastTexts()).toEqual([]);
    expect(useExports.getState().jobs).toHaveLength(2);
    useExports.setState({ jobs: [] });
    // The older one is the newest that fits.
    logged = [withTracks, onDisk()];
    await exportClip({ hasTracks: true });
    expect(useExports.getState().jobs).toHaveLength(0);
    expect(toastTexts()).toEqual(["Already exported as tracks.mp4"]);
  });

  it("finds a clip that had to do without the Tracks, as a new one would have to", async () => {
    logged = [onDisk({ tracksUnreadable: true })];
    for (const hasTracks of [true, false]) await exportClip({ hasTracks });
    expect(useExports.getState().jobs).toHaveLength(0);
    expect(toastTexts()).toEqual(["Already exported as ace.mp4", "Already exported as ace.mp4"]);
  });

  it("exports when the file is gone", async () => {
    logged = [onDisk({}, false)];
    await exportClip();
    exportAnyway();
    expect(runs).toHaveLength(1);
  });

  it("exports when the logged clip is from before the ledger kept the options", async () => {
    logged = [onDisk({ opts: undefined })];
    await exportClip();
    exportAnyway();
    expect(runs).toHaveLength(1);
  });

  it("counts a clip hidden from Recent", async () => {
    logged = [onDisk({ removedFromRecent: true })];
    await exportClip();
    expect(runs).toHaveLength(0);
  });

  it("names the newest of several such files that is still there", async () => {
    logged = [onDisk(), onDisk({ path: "/videos/ace_2.mp4" }), onDisk({ path: "/videos/ace_3.mp4" }, false)];
    await exportClip();
    expect(toastTexts()).toEqual(["Already exported as ace_2.mp4"]);
  });

  it("knows the folder however it is written, and the default one by its path", async () => {
    logged = [onDisk()];
    await exportClip({ dir: "/videos/" });
    mocks.defaultExportDir.mockResolvedValue({ status: "ok", data: "/videos//" });
    await exportClip({ dir: null });
    logged = [onDisk({ path: "C:\\Users\\Nia\\Videos\\ace.mp4" })];
    await exportClip({ dir: "c:/users/nia/videos/" });
    expect(runs).toHaveLength(0);
    expect(toastTexts()).toHaveLength(3);
  });

  it("exports when the ledger can't be read", async () => {
    mocks.getLoggedClips.mockResolvedValue({ status: "error", error: { kind: "parse", message: "broken" } });
    await exportClip();
    expect(runs).toHaveLength(1);
  });
});

describe("Export & upload", () => {
  const request = () => useFireshare.getState().request;
  const exportAndUpload = (onQueued?: () => void) => useExports.getState().exportAndUpload(clipJob(), onQueued);

  beforeEach(() => useFireshare.setState({ request: null }));

  it("exports and then uploads a clip not exported before, once the dialog is sent", async () => {
    const queued = vi.fn();
    await exportAndUpload(queued);
    expect(request()).toMatchObject({ submitLabel: "Export & upload", defaultTitle: "Deadlock", showRange: true, clip: { recording: "rec", offsetS: 0, segments: spec.segments } });
    expect(runs).toHaveLength(0);
    request()!.onSubmit(meta);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(runs[0].args[0]).toMatchObject({ export: { id: "rec", name: "ace" }, path: null, upload: meta });
  });

  it("uploads the file that is already there, with its range", async () => {
    // The ledger's times can be a hair off the ones asked for.
    const segments = [{ startS: 1.0000000001, endS: 8 }];
    logged = [onDisk({ segments })];
    const queued = vi.fn();
    await exportAndUpload(queued);
    expect(request()).toMatchObject({ submitLabel: "Upload", defaultTitle: "Deadlock", showRange: true, clip: { recording: "rec", offsetS: 0, segments } });
    request()!.onSubmit(meta);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(runs[0].args[0]).toEqual({ export: null, path: "/videos/ace.mp4", recording: "rec", upload: meta });
  });

  describe("without a connection", () => {
    const connected = { url: "https://clips.example.com", hasToken: true };
    /** Clipped by another clip, and on the way already: two reasons to ask. */
    const askedTwice = async () => {
      logged = [onDisk({ path: "/videos/boss.mp4", name: "Boss", segments: [{ startS: 2, endS: 7 }] })];
      enqueue();
      await flush();
      useFireshare.setState({ config: null });
    };

    it("opens the dialog, which says so, before any question or the check of the folder", async () => {
      await askedTwice();
      const ready = vi.fn();
      await useExports.getState().exportAndUpload(clipJob(), undefined, ready);
      expect(request()).not.toBeNull();
      expect(useExports.getState().clippedQuestion).toBeNull();
      expect(toastTexts()).toEqual([]);
      expect(ready).not.toHaveBeenCalled();
    });

    it("asks the questions after all when the connection comes while the dialog is open", async () => {
      await askedTwice();
      await exportAndUpload();
      useFireshare.setState({ config: connected });
      await flush();
      expect(request()).toBeNull();
      expect(toastTexts()).toEqual(["ace is already being exported"]);
    });

    it("drops the export when the dialog was closed before", async () => {
      useFireshare.setState({ config: null });
      await exportAndUpload();
      useFireshare.getState().closeUpload();
      useFireshare.setState({ config: connected });
      await flush();
      expect(request()).toBeNull();
    });
  });

  it("goes no further when the folder isn't ready", async () => {
    await useExports.getState().exportAndUpload(clipJob(), undefined, () => Promise.resolve(false));
    expect(request()).toBeNull();
  });
});

describe("the main export, on the main button and Ctrl+E", () => {
  const request = () => useFireshare.getState().request;
  const exportMain = (onQueued?: () => void) => useExports.getState().exportMain(clipJob(), onQueued);

  beforeEach(() => useFireshare.setState({ request: null }));

  it("exports and uploads while Fireshare is connected", async () => {
    const queued = vi.fn();
    await exportMain(queued);
    expect(request()).toMatchObject({ submitLabel: "Export & upload" });
    expect(runs).toHaveLength(0);
    request()!.onSubmit(meta);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(runs[0].args[0]).toMatchObject({ export: { id: "rec" }, upload: meta });
  });

  it.each([null, { url: "https://clips.example.com", hasToken: false }])("only exports while it isn't (%o)", async (config) => {
    useFireshare.setState({ config });
    const queued = vi.fn();
    await exportMain(queued);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(request()).toBeNull();
    expect(runs[0].args[0]).toMatchObject({ export: { id: "rec" }, upload: null });
  });

  describe("by Enter in the Name field", () => {
    const press = async (over: object = {}) => {
      onNameKey({ key: "Enter", repeat: false, nativeEvent: { isComposing: false }, ...over }, () => void exportMain());
      await flush();
    };

    it("opens the upload dialog with Fireshare", async () => {
      await press();
      expect(request()).toMatchObject({ submitLabel: "Export & upload" });
      expect(runs).toHaveLength(0);
    });

    it("exports without it", async () => {
      useFireshare.setState({ config: null });
      await press();
      expect(request()).toBeNull();
      expect(runs).toHaveLength(1);
    });

    it.each([{ repeat: true }, { key: "a" }, { nativeEvent: { isComposing: true } }])("does nothing for a held Enter, another key or one that ends a composition (%o)", async (over) => {
      await press(over);
      expect(request()).toBeNull();
    });
  });
});

describe("exporting a clipped selection", () => {
  const question = () => useExports.getState().clippedQuestion;
  const answer = (exportAnyway: boolean) => useExports.getState().answerClipped(exportAnyway);
  const request = () => useFireshare.getState().request;
  /** Most of what `spec` asks for, under another name. */
  const tighter = () => onDisk({ path: "/videos/boss.mp4", name: "Boss", segments: [{ startS: 2, endS: 7 }] });
  const highlight: HighlightRecord = {
    id: "h1",
    recording: "rec",
    status: "kept",
    segments: [{ startS: 1, endS: 8 }],
    title: "Boss dies",
  } as HighlightRecord;
  const loaded = (records: HighlightRecord[], id = "rec") =>
    useHighlights.setState({ id, state: { kind: "ready", listing: { records, gags: [] } as never } });

  beforeEach(() => {
    useFireshare.setState({ request: null });
  });

  it("asks, naming the clips, and queues nothing until answered", async () => {
    logged = [tighter()];
    const queued = vi.fn();
    await exportClip({}, queued);
    expect(question()?.names).toEqual(["Boss"]);
    expect(runs).toHaveLength(0);
    expect(useExports.getState().jobs).toEqual([]);
    expect(queued).not.toHaveBeenCalled();
    expect(toastTexts()).toEqual([]);
  });

  it("queues exactly what was asked for on Export anyway, once", async () => {
    logged = [tighter()];
    const queued = vi.fn();
    await exportClip({}, queued);
    answer(true);
    answer(true);
    expect(question()).toBeNull();
    expect(queued).toHaveBeenCalledTimes(1);
    expect(useExports.getState().jobs.map((j) => j.export)).toEqual([spec]);
  });

  it("queues nothing on Cancel", async () => {
    logged = [tighter()];
    const queued = vi.fn();
    await exportClip({}, queued);
    answer(false);
    expect(question()).toBeNull();
    expect(queued).not.toHaveBeenCalled();
    expect(useExports.getState().jobs).toEqual([]);
  });

  it("queues a selection that isn't clipped without a question", async () => {
    logged = [onDisk({ segments: [{ startS: 1, endS: 3 }] })];
    await exportClip({ name: "other" });
    expect(question()).toBeNull();
    expect(runs).toHaveLength(1);
  });

  it("counts a highlight of the recording and an export on the way", async () => {
    loaded([highlight]);
    await exportClip();
    expect(question()?.names).toEqual(["Boss dies"]);
    answer(false);
    loaded([]);
    enqueue({ export: { ...spec, name: "first" } });
    await exportClip();
    expect(question()?.names).toEqual(["first (in progress)"]);
  });

  it("counts the highlights also when another recording is opened before the ledger answers", async () => {
    loaded([highlight]);
    const asked = exportClip();
    loaded([], "other");
    await asked;
    expect(question()?.names).toEqual(["Boss dies"]);
    expect(runs).toHaveLength(0);
  });

  it("does so for Export & upload too", async () => {
    loaded([highlight]);
    const asked = useExports.getState().exportAndUpload(clipJob());
    loaded([], "other");
    await asked;
    expect(question()?.names).toEqual(["Boss dies"]);
    expect(request()).toBeNull();
  });

  it("leaves out the highlights of another recording that is open", async () => {
    loaded([highlight], "other");
    await exportClip();
    expect(runs).toHaveLength(1);
  });

  it("doesn't stack a second question", async () => {
    logged = [tighter()];
    const second = vi.fn();
    await Promise.all([exportClip(), exportClip({ name: "two" }, second)]);
    await exportClip({ name: "three" }, second);
    answer(true);
    expect(question()).toBeNull();
    expect(second).not.toHaveBeenCalled();
    expect(useExports.getState().jobs.map((j) => j.export?.name)).toEqual(["ace"]);
  });

  it("isn't asked for an exact repeat, nor after Export again", async () => {
    logged = [onDisk()];
    await exportClip();
    expect(question()).toBeNull();
    toastAction("Export again").run();
    expect(question()).toBeNull();
    expect(runs).toHaveLength(1);
  });

  it("isn't asked for an exact repeat of one under way", async () => {
    enqueue();
    await exportClip();
    expect(question()).toBeNull();
    expect(toastTexts()).toEqual(["ace is already being exported"]);
  });

  it("isn't asked for Retry", async () => {
    enqueue();
    runs[0].end({ kind: "failed", phase: "export", error: { kind: "io", message: "disk full" }, path: null });
    await flush();
    logged = [tighter()];
    await useExports.getState().retry(useExports.getState().jobs[0].jobId);
    expect(question()).toBeNull();
    expect(runs).toHaveLength(2);
  });

  it("isn't blocked when the ledger and the highlights can't be read", async () => {
    mocks.getLoggedClips.mockResolvedValue({ status: "error", error: { kind: "parse", message: "broken" } });
    useHighlights.setState({ id: "rec", state: { kind: "error", message: "broken" } as never });
    await exportClip();
    expect(question()).toBeNull();
    expect(runs).toHaveLength(1);
  });

  it("comes before the upload dialog of Export & upload", async () => {
    logged = [tighter()];
    const queued = vi.fn();
    await useExports.getState().exportAndUpload(clipJob(), queued);
    expect(request()).toBeNull();
    answer(true);
    expect(request()).toMatchObject({ submitLabel: "Export & upload" });
    request()!.onSubmit(meta);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(runs[0].args[0]).toMatchObject({ export: { id: "rec", name: "ace" }, upload: meta });
  });

  it("opens no upload dialog on Cancel", async () => {
    logged = [tighter()];
    await useExports.getState().exportAndUpload(clipJob());
    answer(false);
    expect(request()).toBeNull();
  });

  it("isn't asked when Export & upload goes on with the file that is there", async () => {
    logged = [onDisk()];
    await useExports.getState().exportAndUpload(clipJob());
    expect(question()).toBeNull();
    expect(request()).toMatchObject({ submitLabel: "Upload" });
  });
});

describe("a job cancelled during its upload", () => {
  it("still stands for the file it wrote, which can be uploaded again in its row", async () => {
    enqueue({ upload: meta });
    runs[0].send({ kind: "running", phase: "upload", fraction: 0, exported: result.path });
    runs[0].send({ kind: "running", phase: "upload", fraction: 0.5 });
    runs[0].end({ kind: "cancelled" });
    await flush();
    expect(status()).toEqual({ kind: "cancelled", path: result.path });
    enqueue({ export: null, path: result.path, upload: meta, label: "Upload" });
    expect(useExports.getState().jobs).toHaveLength(1);
    expect(status()).toMatchObject({ kind: "running", phase: "upload" });
  });
});

describe("taking ended jobs off the list", () => {
  const jobs = () => useExports.getState().jobs;

  it("removes one, with the other ended ones of its file, and never one under way", async () => {
    const upload = { export: null, path: "/videos/old.mp4", upload: meta, label: "Upload" };
    enqueue(upload);
    enqueue(upload);
    enqueue();
    for (const i of [0, 1]) {
      runs[i].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "refused" }, path: "/videos/old.mp4" });
      await flush();
    }
    useExports.getState().removeFinished(jobs()[2].jobId);
    expect(jobs()).toHaveLength(3);
    useExports.getState().removeFinished(jobs()[1].jobId);
    expect(jobs().map((j) => j.export?.name)).toEqual(["ace"]);
  });
});

describe("the same export while the first is queued or running", () => {
  const actions = () => useToasts.getState().toasts[0].actions!.map((a) => a.label);

  it("is not queued twice, also when asked twice in one go", async () => {
    const queued = vi.fn();
    await Promise.all([exportClip({}, queued), exportClip({}, queued)]);
    expect(useExports.getState().jobs).toHaveLength(1);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(toastTexts()).toEqual(["ace is already being exported"]);
    expect(actions()).toEqual(["Export again"]);
    toastAction("Export again").run();
    expect(useExports.getState().jobs).toHaveLength(2);
    expect(queued).toHaveBeenCalledTimes(2);
  });

  it("counts one that only waits, with the default folder by its path", async () => {
    enqueue({ export: { ...spec, sessionId: "other" } });
    await exportClip();
    await exportClip({ dir: "/videos/", name: "ace" });
    expect(useExports.getState().jobs).toHaveLength(2);
  });

  it("doesn't count another clip, nor a job that ended without a file", async () => {
    await exportClip();
    await exportClip({ name: "ace 2" });
    exportAnyway();
    await exportClip({ sessionId: "other" });
    expect(useExports.getState().jobs).toHaveLength(3);
    runs[0].end({ kind: "cancelled" });
    await flush();
    await exportClip();
    exportAnyway();
    expect(useExports.getState().jobs).toHaveLength(4);
  });

  it("is said by Export & upload too, which can go on anyway", async () => {
    useFireshare.setState({ request: null });
    await exportClip();
    await useExports.getState().exportAndUpload(clipJob());
    expect(useFireshare.getState().request).toBeNull();
    expect(toastTexts()).toEqual(["ace is already being exported"]);
    toastAction("Export again").run();
    expect(useFireshare.getState().request).toMatchObject({ submitLabel: "Export & upload" });
  });
});

describe("Retry of a failed export whose clip exists by now", () => {
  const retry = async () => {
    void useExports.getState().retry(useExports.getState().jobs[0].jobId);
    await flush();
  };
  const failThenToastsCleared = async () => {
    await exportClip();
    runs[0].end({ kind: "failed", phase: "export", error: { kind: "io", message: "The drive is full." }, path: null });
    await flush();
    useToasts.setState({ toasts: [] });
  };

  it("names the file, and writes it again only with Export again", async () => {
    await failThenToastsCleared();
    logged = [onDisk()];
    await retry();
    expect(runs).toHaveLength(1);
    expect(status().kind).toBe("failed");
    expect(toastTexts()).toEqual(["Already exported as ace.mp4"]);
    toastAction("Export again").run();
    expect(runs).toHaveLength(2);
    expect(useExports.getState().jobs).toHaveLength(1);
  });

  it("says so while the clip is being exported by another job", async () => {
    await failThenToastsCleared();
    await exportClip();
    await retry();
    expect(status().kind).toBe("failed");
    expect(toastTexts()).toEqual(["ace is already being exported"]);
  });
});

describe("one row per file", () => {
  const exported = async () => {
    enqueue();
    runs[0].end({ kind: "done", record: null, export: result, upload: null });
    await flush();
  };
  const upload = () => enqueue({ export: null, path: result.path, upload: meta, label: "Upload" });
  const link = { url: URL, duplicate: false, videoId: "v1" };

  it("uploads a finished export in its own row", async () => {
    await exported();
    enqueue({ export: { ...spec, name: "other" } });
    upload();
    const jobs = useExports.getState().jobs;
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ export: null, path: result.path, label: "Original quality", clip: { recording: "rec", offsetS: 0, segments: spec.segments } });
    expect(jobs[0].status.kind).toBe("queued");
    runs[1].end({ kind: "cancelled" });
    await flush();
    expect(runs[2].args.slice(0, 2)).toEqual([{ export: null, path: result.path, recording: "rec", upload: meta }, useExports.getState().jobs[0].jobId]);
    runs[2].end({ kind: "done", record: null, export: null, upload: link });
    await flush();
    expect(useExports.getState().jobs).toHaveLength(2);
    expect(status(0)).toMatchObject({ kind: "done", path: result.path, upload: link });
  });

  it("uploads again in the row of a failed upload", async () => {
    await exported();
    upload();
    runs[1].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "too large" }, path: result.path });
    await flush();
    upload();
    expect(useExports.getState().jobs).toHaveLength(1);
    expect(status().kind).toBe("running");
  });

  it("leaves a row that is still uploading alone", async () => {
    await exported();
    upload();
    upload();
    expect(useExports.getState().jobs).toHaveLength(2);
    expect(status(0)).toMatchObject({ kind: "running" });
  });
});
