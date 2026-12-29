import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipContext, StepStatus, UploadedClip } from "../bindings";

const mocks = vi.hoisted(() => ({ listUploadedClips: vi.fn(), fireshareReviewStates: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

import { followTranscript, whyNotReviewable, type TranscriptState } from "./clipTranscript";
import { useFireshare } from "./fireshare";
import { POLL_MS, refreshReviewStates, stopReviewPolling, useReviewStates } from "./reviewStates";

const SERVER = "https://clips.example.com";
const upload: UploadedClip = { kind: "export", recording: "rec", title: "clip", clipPath: null, exists: false, url: `${SERVER}/w/aa` };
const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });

/** What Fireshare answers for the clip: how far the transcription is, and whether there is a transcript. */
const context = (scribe: StepStatus | null, words: string[] | null = null): ClipContext => ({
  title: null,
  duration: null,
  transcript: words && { language: null, speakers: [], fromTracks: false, correction: null, transcription: null, words: words.map((text, i) => ({ text, start: i, end: i + 1, speaker: "speaker_0", unsure: false })) as never },
  laughter: [],
  steps: scribe ? [{ name: "scribe", status: scribe }] : [],
  review: { state: null, by: null, at: null, automatic: false, savedBy: null, savedAt: null },
});

/** The server's polled answer from now on. */
const serverSays = (scribeStatus: StepStatus) =>
  mocks.fireshareReviewStates.mockImplementation(() => ok({ supported: true, clips: [{ videoId: "aa", scribeStatus, reviewState: scribeStatus === "done" ? "awaiting_review" : null, hasCorrection: false }] }));

let state: TranscriptState;
let reload: ReturnType<typeof vi.fn<() => void>>;
let clip: ReturnType<typeof followTranscript>;

beforeEach(() => {
  vi.useFakeTimers();
  useFireshare.setState({ config: { url: SERVER, hasToken: true } });
  useReviewStates.setState({ states: new Map(), uploads: [] });
  mocks.listUploadedClips.mockReset().mockImplementation(() => ok([upload]));
  mocks.fireshareReviewStates.mockReset();
  state = "loading";
  reload = vi.fn<() => void>();
  clip = followTranscript("aa", { reload, onChange: (s) => (state = s) });
  clip.loading();
});
afterEach(() => {
  clip.stop();
  stopReviewPolling();
  vi.useRealTimers();
});

describe("where the open clip's transcript stands", () => {
  it.each([
    ["a transcript", context("done", ["hi"]), "ready"],
    ["a transcript without words", context("done", []), "ready"],
    ["a waiting transcription", context("pending"), "transcribing"],
    ["a running transcription", context("running"), "transcribing"],
    ["a failed transcription", context("failed"), "failed"],
    ["a transcription that found nothing", context("done"), "none"],
    ["no transcription at all", context(null), "none"],
  ] as const)("with %s", (_, ctx, expected) => {
    clip.loaded(ctx);
    expect(state).toBe(expected);
  });

  it("is loading again when a failed load is retried", () => {
    clip.loadFailed();
    expect(state).toBe("loadFailed");
    clip.loading();
    expect(state).toBe("loading");
  });
});

describe("a clip still being transcribed", () => {
  it("loads once the polled state says done, and says so until then", async () => {
    serverSays("running");
    clip.loaded(context("running"));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reload).not.toHaveBeenCalled();
    serverSays("done");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    clip.loading();
    expect(state).toBe("transcribing");
    clip.loaded(context("done", ["hi"]));
    expect(state).toBe("ready");
  });

  it("is asked about even if the last polled state, read before, is an older one", async () => {
    serverSays("done");
    await refreshReviewStates();
    clip.loading();
    clip.loaded(context("running"));
    expect([state, reload.mock.calls.length]).toEqual(["transcribing", 0]);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("loads again if it got done while the clip was loading", async () => {
    serverSays("done");
    await refreshReviewStates();
    clip.loaded(context("running"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("asks no faster than the poll if Fireshare says done but has no transcript yet", async () => {
    serverSays("done");
    reload.mockImplementation(() => {
      clip.loading();
      clip.loaded(context("running"));
    });
    clip.loaded(context("running"));
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("says when the transcription fails, and that it runs again", async () => {
    serverSays("failed");
    clip.loaded(context("running"));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(state).toBe("failed");
    serverSays("running");
    await refreshReviewStates();
    expect(state).toBe("transcribing");
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps asking after a read that failed", async () => {
    mocks.fireshareReviewStates.mockRejectedValueOnce(new Error("offline"));
    clip.loaded(context("running"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await vi.advanceTimersByTimeAsync(POLL_MS);
    serverSays("done");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

it("a clip with a transcript is never loaded by itself, so no edit is lost", async () => {
  clip.loaded(context("done", ["hi"]));
  serverSays("running");
  await refreshReviewStates();
  serverSays("done");
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(reload).not.toHaveBeenCalled();
  expect(state).toBe("ready");
});

it("a closed clip neither loads nor keeps the app asking", async () => {
  serverSays("done");
  clip.loaded(context("running"));
  clip.stop();
  await vi.advanceTimersByTimeAsync(POLL_MS * 4);
  expect(reload).not.toHaveBeenCalled();
  expect(mocks.fireshareReviewStates.mock.calls.length).toBeLessThanOrEqual(1);
});

describe("Mark reviewed and R", () => {
  it("are there with a transcript, also one without words", () => {
    expect(whyNotReviewable("ready")).toBeNull();
  });

  it.each([
    ["loading", /loading/],
    ["loadFailed", /could not be loaded/],
    ["transcribing", /transcribing/],
    ["failed", /failed/],
    ["none", /no transcript/],
  ] as const)("mark nothing while the transcript is %s, and R says why", (transcript, why) => {
    expect(whyNotReviewable(transcript)).toMatch(why);
  });
});
