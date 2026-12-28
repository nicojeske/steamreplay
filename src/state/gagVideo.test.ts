import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Gag, JobEvent } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({ publishGagVideo: vi.fn(), getHighlights: vi.fn(), cancelJob: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));
const reviewStates = vi.hoisted(() => ({ refreshReviewStates: vi.fn() }));
vi.mock("./reviewStates", () => reviewStates);

import { makeGagVideo, retryFailed, uploadGagVideo, useHighlights } from "./highlights";
import { useFireshare } from "./fireshare";
import { useToasts } from "./toasts";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const flush = () => new Promise((r) => setTimeout(r, 0));

const gag: Gag = {
  id: "g1",
  title: "Nico vs. Claw",
  reason: "Kehrt wieder",
  members: ["h1", "h2", "h3"],
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  video: "/data/clips/rec.g1.mp4",
};
const URL = "https://clips.example.com/w/abc";

type Job = { args: unknown[]; send: (e: JobEvent) => void; end: (e: JobEnd) => void };
let jobs: Job[] = [];
const toastTexts = () => useToasts.getState().toasts.map((t) => t.text);
const gagJobs = () => useHighlights.getState().gagJobs;
const failed = () => useHighlights.getState().failedJobs;

beforeEach(() => {
  jobs = [];
  for (const m of Object.values(mocks)) m.mockReset();
  reviewStates.refreshReviewStates.mockReset();
  mocks.publishGagVideo.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => {
        const events = args[args.length - 1] as { onmessage: (e: JobEvent) => void };
        jobs.push({ args, send: (e) => events.onmessage(e), end: (e) => resolve({ status: "ok", data: e }) });
      }),
  );
  mocks.getHighlights.mockImplementation(() => ok({ records: [], gags: [gag], staleGagVideos: [] }));
  useHighlights.setState({
    id: "rec",
    state: { kind: "ready", listing: { records: [], gags: [gag], staleGagVideos: [] } as never },
    gagJobs: [],
    failedJobs: [],
  });
  useFireshare.setState({ config: { url: "https://clips.example.com", hasToken: true } });
  useToasts.setState({ toasts: [] });
});

describe("Make video", () => {
  it("runs the job from the make step, without an upload, and shows its progress", async () => {
    makeGagVideo(gag);
    expect(mocks.publishGagVideo).toHaveBeenCalledWith("rec", "g1", true, null, expect.any(String), expect.anything());
    expect(gagJobs()).toMatchObject([{ recording: "rec", gagId: "g1", title: "Nico vs. Claw", phase: "making", fraction: 0 }]);
    jobs[0].send({ kind: "running", phase: "export", fraction: 0.4 });
    expect(gagJobs()).toMatchObject([{ phase: "making", fraction: 0.4 }]);
    jobs[0].end({ kind: "done", record: null, export: null, upload: null });
    await flush();
    expect(gagJobs()).toEqual([]);
    expect(mocks.getHighlights).toHaveBeenCalledWith("rec", 0);
    expect(toastTexts()).toEqual([]);
    expect(failed()).toEqual([]);
  });

  it("does nothing while the gag's job is running", () => {
    makeGagVideo(gag);
    makeGagVideo(gag);
    uploadGagVideo(gag, "Deadlock");
    expect(mocks.publishGagVideo).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed job, naming the missing clip, and Retry makes it again", async () => {
    makeGagVideo(gag);
    jobs[0].end({
      kind: "failed",
      phase: "export",
      error: { kind: "notFound", message: "the clip of “Ace” (h2) is missing; no video was made" },
      path: null,
    });
    await flush();
    expect(gagJobs()).toEqual([]);
    expect(toastTexts()[0]).toContain("the clip of “Ace” (h2) is missing");
    expect(failed()).toMatchObject([{ kind: "gag", gagId: "g1", title: "Nico vs. Claw", message: "the clip of “Ace” (h2) is missing; no video was made" }]);
    useToasts.getState().toasts[0].actions?.find((a) => a.label === "Retry")?.run();
    await flush();
    expect(mocks.publishGagVideo).toHaveBeenCalledTimes(2);
    expect(failed()).toEqual([]);
  });

  it("retries with another recording open, and says so when the gag is gone", async () => {
    const fail = async () => {
      jobs[jobs.length - 1].end({ kind: "failed", phase: "export", error: { kind: "io", message: "disk full" }, path: null });
      await flush();
    };
    makeGagVideo(gag);
    useHighlights.setState({ id: "other" });
    await fail();
    await retryFailed(failed()[0].jobId);
    expect(mocks.publishGagVideo.mock.calls[1].slice(0, 4)).toEqual(["rec", "g1", true, null]);
    await fail();
    useToasts.setState({ toasts: [] });
    mocks.getHighlights.mockImplementation(() => ok({ records: [], gags: [], staleGagVideos: [] }));
    await retryFailed(failed()[0].jobId);
    expect(mocks.publishGagVideo).toHaveBeenCalledTimes(2);
    expect(toastTexts()).toEqual(["Nothing to retry: the running gag “Nico vs. Claw” is gone"]);
    expect(failed()).toEqual([]);
  });

  it("says nothing of a cancelled job", async () => {
    makeGagVideo(gag);
    jobs[0].end({ kind: "cancelled" });
    await flush();
    expect(toastTexts()).toEqual([]);
    expect(gagJobs()).toEqual([]);
  });
});

describe("Upload", () => {
  it("runs the job from the upload step with the recording's game and refreshes the review states", async () => {
    uploadGagVideo(gag, "Deadlock");
    expect(mocks.publishGagVideo).toHaveBeenCalledWith(
      "rec",
      "g1",
      false,
      { steamGame: "Deadlock", game: null },
      expect.any(String),
      expect.anything(),
    );
    expect(gagJobs()).toMatchObject([{ gagId: "g1", phase: "uploading" }]);
    jobs[0].end({ kind: "done", record: null, export: null, upload: { videoId: "abc", url: URL, duplicate: false } });
    await flush();
    expect(reviewStates.refreshReviewStates).toHaveBeenCalled();
    expect(toastTexts()).toEqual([]);
  });

  it("does nothing without Fireshare", () => {
    useFireshare.setState({ config: null });
    uploadGagVideo(gag, "Deadlock");
    expect(mocks.publishGagVideo).not.toHaveBeenCalled();
  });

  it("shows why it failed, with Retry", async () => {
    uploadGagVideo(gag, "Deadlock");
    jobs[0].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "server down" }, path: null });
    await flush();
    expect(toastTexts()[0]).toContain("server down");
    useToasts.getState().toasts[0].actions?.find((a) => a.label === "Retry")?.run();
    await flush();
    expect(mocks.publishGagVideo.mock.calls[1].slice(0, 4)).toEqual(["rec", "g1", false, { steamGame: "Deadlock", game: null }]);
  });
});
