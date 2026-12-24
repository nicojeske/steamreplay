import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipReviewState, UploadedClip } from "../bindings";

const mocks = vi.hoisted(() => ({
  listUploadedClips: vi.fn(),
  fireshareReviewStates: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));

import { POLL_MS, stopReviewPolling, refreshReviewStates, useReviewStates } from "./reviewStates";
import { useFireshare } from "./fireshare";

const SERVER = "https://clips.example.com";
const upload = (id: string, server = SERVER): UploadedClip => ({
  kind: "export",
  recording: "rec",
  title: id,
  clipPath: null,
  exists: false,
  url: `${server}/w/${id}`,
});
const answer = (videoId: string, scribeStatus: ClipReviewState["scribeStatus"], reviewState: ClipReviewState["reviewState"] = null): ClipReviewState => ({
  videoId,
  scribeStatus,
  reviewState,
  hasCorrection: false,
});
const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });

beforeEach(() => {
  vi.useFakeTimers();
  useFireshare.setState({ config: { url: SERVER, hasToken: true } });
  useReviewStates.setState({ states: new Map(), uploads: [] });
  mocks.listUploadedClips.mockReset();
  mocks.fireshareReviewStates.mockReset();
});
afterEach(() => {
  stopReviewPolling();
  vi.useRealTimers();
});

describe("review states store", () => {
  it("asks once for the clips on the connected server and keeps the answers by video id", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa"), upload("bb"), upload("cc", "https://other.example"), upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValue(ok({ supported: true, clips: [answer("aa", "done", "reviewed")] }));
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(1);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledWith(["aa", "bb"]);
    expect(useReviewStates.getState().states.get("aa")?.reviewState).toBe("reviewed");
    expect(useReviewStates.getState().states.has("bb")).toBe(false);
  });

  it("polls every 30 s while a clip is Transcribing and stops when nothing is", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates
      .mockReturnValueOnce(ok({ supported: true, clips: [answer("aa", "running")] }))
      .mockReturnValueOnce(ok({ supported: true, clips: [answer("aa", "running")] }))
      .mockReturnValueOnce(ok({ supported: true, clips: [answer("aa", "done", "awaiting_review")] }));
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(3);
  });

  it("does not poll when nothing is Transcribing", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValue(ok({ supported: true, clips: [answer("aa", "failed")] }));
    await refreshReviewStates();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(1);
  });

  it("shows no states and makes no error for a Fireshare without review support", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValue(ok({ supported: false, clips: [] }));
    await refreshReviewStates();
    expect(useReviewStates.getState().states.size).toBe(0);
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(1);
  });

  it("makes no call while Fireshare is not connected or there is no linked upload", async () => {
    useFireshare.setState({ config: { url: null, hasToken: false } });
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).not.toHaveBeenCalled();
    useFireshare.setState({ config: { url: SERVER, hasToken: true } });
    mocks.listUploadedClips.mockReturnValue(ok([]));
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).not.toHaveBeenCalled();
  });

  it("keeps the earlier states when a call fails", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValueOnce(ok({ supported: true, clips: [answer("aa", "done", "reviewed")] }));
    await refreshReviewStates();
    mocks.fireshareReviewStates.mockReturnValueOnce(Promise.resolve({ status: "error", error: { kind: "fireshare", message: "down" } }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await refreshReviewStates();
    expect(useReviewStates.getState().states.get("aa")?.reviewState).toBe("reviewed");
    expect(useReviewStates.getState().error).toBe("down");
    mocks.fireshareReviewStates.mockReturnValueOnce(ok({ supported: true, clips: [] }));
    await refreshReviewStates();
    expect(useReviewStates.getState().error).toBeNull();
  });

  it("lets the latest refresh win when two overlap", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    let release: (v: unknown) => void = () => {};
    mocks.fireshareReviewStates
      .mockReturnValueOnce(new Promise((r) => (release = r)))
      .mockReturnValueOnce(ok({ supported: true, clips: [answer("aa", "done", "reviewed")] }));
    const first = refreshReviewStates();
    await vi.advanceTimersByTimeAsync(0);
    await refreshReviewStates();
    release({ status: "ok", data: { supported: true, clips: [answer("aa", "failed")] } });
    await first;
    expect(useReviewStates.getState().states.get("aa")?.reviewState).toBe("reviewed");
  });

  it("drops a read that finishes after polling was stopped, and schedules nothing", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    let release: (v: unknown) => void = () => {};
    mocks.fireshareReviewStates.mockReturnValueOnce(new Promise((r) => (release = r)));
    const read = refreshReviewStates();
    await vi.advanceTimersByTimeAsync(0);
    stopReviewPolling();
    release({ status: "ok", data: { supported: true, clips: [answer("aa", "running")] } });
    await read;
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(mocks.fireshareReviewStates).toHaveBeenCalledTimes(1);
  });
});
