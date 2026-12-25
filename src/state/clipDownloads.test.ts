import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ needReviewClips: vi.fn(), downloadReviewClip: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class { onmessage = () => {}; } }));

import type { QueueEntry } from "../lib/reviewQueue";
import { useFireshare } from "./fireshare";
import { clipFileGone, clipVideo, needClips, retryDownload, useClipDownloads } from "./clipDownloads";

const entry = (videoId: string, clipPath: string | null = null): QueueEntry => ({
  videoId,
  url: `https://clips.example.com/w/${videoId}`,
  title: videoId,
  uploader: "tim",
  own: false,
  game: null,
  duration: null,
  edited: false,
  reviewing: [],
  recording: null,
  clipPath,
  place: 0,
});
const [A, B, C] = [entry("aa"), entry("bb"), entry("cc")];
const HERE = entry("dd", "/clips/d.mp4");

/** The downloads asked for so far, and what ends or moves each. */
type Asked = { id: string; done: () => void; fail: (message: string, kind?: string) => void; progress: (fraction: number) => void };
let asked: Asked[] = [];
/** The video ids of `asked`. */
const ids = () => asked.map((a) => a.id);
const flush = () => new Promise((r) => setTimeout(r));
const shown = (e: QueueEntry) => clipVideo(useClipDownloads.getState(), e, true);

beforeEach(async () => {
  needClips(null, null, true);
  await flush();
  asked = [];
  mocks.needReviewClips.mockReset().mockResolvedValue(null);
  mocks.downloadReviewClip.mockReset().mockImplementation(
    (id: string, channel: { onmessage: (p: { fraction: number }) => void }) =>
      new Promise((resolve) =>
        asked.push({
          id,
          done: () => resolve({ status: "ok", data: `/cache/${id}.mp4` }),
          fail: (message, kind = "fireshare") => resolve({ status: "error", error: { kind, message } }),
          progress: (fraction) => channel.onmessage({ fraction }),
        }),
      ),
  );
});

describe("the videos of the clip editor", () => {
  it("downloads the open clip with its progress, then the next one", async () => {
    needClips(A, B, true);
    expect(shown(A)).toEqual({ kind: "downloading", fraction: null });
    await flush();
    expect(ids()).toEqual(["aa"]);
    asked[0].progress(0.4);
    expect(shown(A)).toEqual({ kind: "downloading", fraction: 0.4 });
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("aa", null);

    asked[0].done();
    await flush();
    asked[0].progress(1);
    expect(shown(A)).toEqual({ kind: "here", file: "/cache/aa.mp4" });
    expect(ids()).toEqual(["aa", "bb"]);
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("aa", "bb");
  });

  it("never downloads a clip whose file is on this PC", async () => {
    needClips(HERE, entry("ee", "/clips/e.mp4"), true);
    await flush();
    expect(shown(HERE)).toEqual({ kind: "here", file: "/clips/d.mp4" });
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("dd", null);
    needClips(HERE, B, true);
    await flush();
    expect(ids()).toEqual(["bb"]);
  });

  it("going to the next clip keeps its download, running or done", async () => {
    needClips(HERE, B, true);
    await flush();
    asked[0].progress(0.7);
    needClips(B, C, true);
    expect(shown(B)).toEqual({ kind: "downloading", fraction: 0.7 });
    await flush();
    asked[0].done();
    await flush();
    asked[1].done();
    await flush();
    needClips(C, null, true);
    await flush();
    expect(shown(C)).toEqual({ kind: "here", file: "/cache/cc.mp4" });
    expect(ids()).toEqual(["bb", "cc"]);
  });

  it("drops the download of a clip that was left, and what it still says", async () => {
    needClips(A, B, true);
    await flush();
    needClips(C, B, true);
    await flush();
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("cc", null);
    asked[0].progress(0.9);
    asked[0].fail("cancelled");
    await flush();
    expect(ids()).toEqual(["aa", "cc"]);
    needClips(A, B, true);
    expect(shown(A)).toEqual({ kind: "downloading", fraction: null });
    await flush();
    expect(ids()).toEqual(["aa", "cc", "aa"]);
  });

  it("fetches another clip ahead once the next one is taken, and keeps the open one", async () => {
    needClips(A, B, true);
    await flush();
    asked[0].done();
    await flush();
    needClips(A, C, true);
    await flush();
    expect(ids()).toEqual(["aa", "bb", "cc"]);
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("aa", "cc");
    asked[1].done();
    await flush();
    expect([...useClipDownloads.getState().downloads.keys()]).toEqual(["aa", "cc"]);
    expect(shown(A)).toEqual({ kind: "here", file: "/cache/aa.mp4" });
  });

  it("says why a download failed, fetches nothing ahead then, and tries again when asked", async () => {
    needClips(A, B, true);
    await flush();
    asked[0].fail("There is no video file for this clip");
    await flush();
    expect(shown(A)).toEqual({ kind: "failed", message: "There is no video file for this clip.", details: undefined });
    expect(ids()).toEqual(["aa"]);
    // The list was read again.
    needClips(A, { ...B }, true);
    await flush();
    expect(ids()).toEqual(["aa"]);

    retryDownload("aa");
    expect(shown(A)).toEqual({ kind: "downloading", fraction: null });
    await flush();
    expect(ids()).toEqual(["aa", "aa"]);
  });

  it("tries a failed fetch ahead again once that clip is opened, not before", async () => {
    needClips(HERE, B, true);
    await flush();
    asked[0].fail("Fireshare had an error (500)");
    await flush();
    needClips(HERE, { ...B }, true);
    await flush();
    expect(ids()).toEqual(["bb"]);
    needClips(B, null, true);
    expect(shown(B)).toEqual({ kind: "downloading", fraction: null });
    await flush();
    expect(ids()).toEqual(["bb", "bb"]);
  });

  it("downloads a clip whose file turns out to be gone", async () => {
    needClips(HERE, null, true);
    clipFileGone("/clips/d.mp4");
    expect(shown(HERE)).toEqual({ kind: "downloading", fraction: null });
    await flush();
    asked[0].done();
    await flush();
    expect(shown(HERE)).toEqual({ kind: "here", file: "/cache/dd.mp4" });
    clipFileGone("/cache/dd.mp4");
    expect(shown(HERE)).toMatchObject({ kind: "failed" });
  });

  it("tells the status how the open clip's download ended, also one that began ahead", async () => {
    useFireshare.setState({ trouble: null });
    needClips(HERE, B, true);
    await flush();
    needClips(B, null, true);
    asked[0].fail("No answer from Fireshare", "unreachable");
    await flush();
    expect(useFireshare.getState().trouble).toBe("unreachable");
  });

  it("tells the status nothing about a clip nobody has opened", async () => {
    useFireshare.setState({ trouble: null });
    needClips(HERE, B, true);
    await flush();
    asked[0].fail("No answer from Fireshare", "unreachable");
    await flush();
    expect(useFireshare.getState().trouble).toBeNull();
  });

  it("stops the open clip's download once this Fireshare can't be asked about it, and lets the cache have it", async () => {
    needClips(A, B, true);
    await flush();
    needClips(A, B, false);
    await flush();
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith(null, null);
    expect(clipVideo(useClipDownloads.getState(), A, false)).toEqual({ kind: "missing" });
    expect(ids()).toEqual(["aa"]);
  });

  it("goes on playing a video that is here already, and keeps it", async () => {
    needClips(A, B, true);
    await flush();
    asked[0].done();
    await flush();
    needClips(A, B, false);
    await flush();
    expect(clipVideo(useClipDownloads.getState(), A, false)).toEqual({ kind: "here", file: "/cache/aa.mp4" });
    expect(mocks.needReviewClips).toHaveBeenLastCalledWith("aa", null);
  });

  it("downloads nothing from a Fireshare that can't send it", async () => {
    needClips(A, B, false);
    await flush();
    expect(ids()).toEqual([]);
    expect(clipVideo(useClipDownloads.getState(), A, false)).toEqual({ kind: "missing" });
    expect(clipVideo(useClipDownloads.getState(), HERE, false)).toEqual({ kind: "here", file: "/clips/d.mp4" });
  });
});
