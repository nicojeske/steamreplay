import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipReviewState, QueuedClip, UploadedClip } from "../bindings";

const mocks = vi.hoisted(() => ({
  listUploadedClips: vi.fn(),
  fireshareReviewStates: vi.fn(),
  fireshareReviewQueue: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));

import { keepPolling, POLL_MS, stopReviewPolling, refreshReviewStates, useReviewStates } from "./reviewStates";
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
const queued = (videoId: string): QueuedClip => ({ videoId, url: `${SERVER}/w/${videoId}`, title: videoId, uploader: "Tim", own: false, game: null, duration: null, heldAt: null, hasCorrection: false, reviewing: [] });
const refused = (message: string) => Promise.resolve({ status: "error" as const, error: { kind: "fireshare", message } });
const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });

beforeEach(() => {
  vi.useFakeTimers();
  useFireshare.setState({ config: { url: SERVER, hasToken: true } });
  useReviewStates.setState(useReviewStates.getInitialState(), true);
  mocks.listUploadedClips.mockReset();
  mocks.fireshareReviewStates.mockReset();
  mocks.fireshareReviewQueue.mockReset();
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

  it("makes no call while Fireshare is not connected", async () => {
    useFireshare.setState({ config: { url: null, hasToken: false } });
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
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

describe("the clips awaiting review", () => {
  const answers = (tokenQueue: boolean, ...clips: ClipReviewState[]) => ok({ supported: true, tokenQueue, clips });
  const waiting = () => useReviewStates.getState().waiting?.map((c) => c.videoId) ?? null;
  beforeEach(() => {
    mocks.listUploadedClips.mockReturnValue(ok([]));
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("are read from a Fireshare that says a token may, also without any upload from this PC", async () => {
    mocks.fireshareReviewStates.mockReturnValue(answers(true));
    mocks.fireshareReviewQueue.mockReturnValue(ok([queued("aa"), queued("bb")]));
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).toHaveBeenCalledWith([]);
    expect(waiting()).toEqual(["aa", "bb"]);
  });

  it("are never asked for without that word", async () => {
    mocks.fireshareReviewStates.mockReturnValue(answers(false));
    await refreshReviewStates();
    expect(mocks.fireshareReviewQueue).not.toHaveBeenCalled();
    expect(waiting()).toBeNull();
  });

  it("stay as they were when a read fails, which is said, while the uploads' states go on", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValueOnce(answers(true, answer("aa", "running")));
    mocks.fireshareReviewQueue.mockReturnValueOnce(ok([queued("bb")]));
    await refreshReviewStates();
    mocks.fireshareReviewStates.mockReturnValueOnce(answers(true, answer("aa", "done", "awaiting_review")));
    mocks.fireshareReviewQueue.mockReturnValueOnce(refused("down"));
    await refreshReviewStates();
    expect(waiting()).toEqual(["bb"]);
    expect(useReviewStates.getState().error).toBe("down");
    expect(useReviewStates.getState().states.get("aa")?.reviewState).toBe("awaiting_review");
    mocks.fireshareReviewStates.mockReturnValueOnce(refused("down, too"));
    await refreshReviewStates();
    expect(waiting()).toEqual(["bb"]);
    expect(useReviewStates.getState().error).toBe("down, too");
  });

  it("of another server are gone at once when the connection changes", async () => {
    mocks.fireshareReviewStates.mockReturnValueOnce(answers(true));
    mocks.fireshareReviewQueue.mockReturnValueOnce(ok([queued("aa")]));
    await refreshReviewStates();
    useFireshare.setState({ config: { url: "https://other.example", hasToken: true } });
    mocks.fireshareReviewStates.mockReturnValueOnce(refused("down"));
    await refreshReviewStates();
    expect(waiting()).toBeNull();
  });

  it("are read every 30 s while someone looks at them, also after a failure", async () => {
    mocks.fireshareReviewStates.mockReturnValue(answers(true));
    mocks.fireshareReviewQueue.mockReturnValueOnce(ok([])).mockReturnValueOnce(refused("down")).mockReturnValue(ok([queued("aa")]));
    const stop = keepPolling();
    await refreshReviewStates();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(useReviewStates.getState().error).toBe("down");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(waiting()).toEqual(["aa"]);
    stop();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    // The read that was due when they stopped looking is the last.
    expect(mocks.fireshareReviewQueue).toHaveBeenCalledTimes(4);
  });

  it("asks for the state of an open clip nobody here uploaded, as long as it is waited for", async () => {
    mocks.listUploadedClips.mockReturnValue(ok([upload("aa")]));
    mocks.fireshareReviewStates.mockReturnValue(answers(false));
    const stop = keepPolling("bb");
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).toHaveBeenLastCalledWith(["aa", "bb"]);
    stop();
    await refreshReviewStates();
    expect(mocks.fireshareReviewStates).toHaveBeenLastCalledWith(["aa"]);
  });
});

describe("whether the list of clips awaiting review was read", () => {
  const states = (tokenQueue: boolean) => ok({ supported: true, tokenQueue, clips: [] });
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.listUploadedClips.mockReturnValue(ok([]));
  });

  it("is not until an answer came, and stays so when a later read of the list fails", async () => {
    mocks.fireshareReviewStates.mockReturnValue(states(true));
    mocks.fireshareReviewQueue.mockReturnValueOnce(refused("No")).mockReturnValueOnce(ok([queued("aa")])).mockReturnValueOnce(refused("No"));
    await refreshReviewStates();
    expect(useReviewStates.getState().listRead).toBe(false);
    await refreshReviewStates();
    expect(useReviewStates.getState().listRead).toBe(true);
    await refreshReviewStates();
    expect(useReviewStates.getState()).toMatchObject({ listRead: true, waiting: [queued("aa")] });
  });

  it("is from an older Fireshare's states", async () => {
    mocks.fireshareReviewStates.mockReturnValue(states(false));
    await refreshReviewStates();
    expect(useReviewStates.getState().listRead).toBe(true);
  });

  it("is not once disconnected", async () => {
    mocks.fireshareReviewStates.mockReturnValue(states(false));
    await refreshReviewStates();
    useFireshare.getState().setConfig({ url: SERVER, hasToken: false });
    await refreshReviewStates();
    expect(useReviewStates.getState().listRead).toBe(false);
  });

  it("starts again after connecting anew, also to the same server", async () => {
    mocks.fireshareReviewStates.mockReturnValue(states(true));
    mocks.fireshareReviewQueue.mockReturnValueOnce(ok([queued("aa")])).mockReturnValueOnce(refused("No"));
    await refreshReviewStates();
    // Another account.
    useFireshare.getState().setConfig({ url: SERVER, hasToken: true });
    await refreshReviewStates();
    expect(useReviewStates.getState()).toMatchObject({ listRead: false, waiting: [] });
  });
});
