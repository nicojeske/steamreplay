import { describe, expect, it } from "vitest";
import type { ClipReviewState, ReviewState, StepStatus } from "../bindings";
import { chipOf, hasTranscript, shouldPoll, videoIdOf } from "./reviewState";

const state = (
  scribeStatus: StepStatus | null,
  reviewState: ReviewState | null,
  hasCorrection = false,
  videoId = "aa",
): ClipReviewState => ({ videoId, scribeStatus, reviewState, hasCorrection });

describe("videoIdOf", () => {
  const server = "https://clips.example.com";

  it("takes the id of a link to the connected server", () => {
    expect(videoIdOf(`${server}/w/0a1b2c`, server)).toBe("0a1b2c");
  });

  it("ignores a trailing slash, query and hash on either side, and the case of the server", () => {
    expect(videoIdOf(`${server}/w/0a1b2c/`, `${server}/`)).toBe("0a1b2c");
    expect(videoIdOf(`${server}/w/0a1b2c?t=5#x`, server)).toBe("0a1b2c");
    expect(videoIdOf("HTTPS://Clips.Example.com/w/0a1b2c", server)).toBe("0a1b2c");
  });

  it("counts only the connected server, scheme and port included", () => {
    expect(videoIdOf("https://other.example.com/w/0a1b2c", server)).toBeNull();
    expect(videoIdOf("http://clips.example.com/w/0a1b2c", server)).toBeNull();
    expect(videoIdOf("https://clips.example.com:8443/w/0a1b2c", server)).toBeNull();
    expect(videoIdOf("https://clips.example.com.evil.example/w/0a1b2c", server)).toBeNull();
  });

  it("counts a server with a path prefix", () => {
    expect(videoIdOf("https://h.example/fs/w/0a1b2c", "https://h.example/fs")).toBe("0a1b2c");
    expect(videoIdOf("https://h.example/w/0a1b2c", "https://h.example/fs")).toBeNull();
  });

  it("is null for anything that is not a video link, or with no server connected", () => {
    expect(videoIdOf(`${server}/`, server)).toBeNull();
    expect(videoIdOf(`${server}/w/`, server)).toBeNull();
    expect(videoIdOf(`${server}/w/not-hex!`, server)).toBeNull();
    expect(videoIdOf(`${server}/w/0a1b2c/extra`, server)).toBeNull();
    expect(videoIdOf(`${server}/x/0a1b2c`, server)).toBeNull();
    expect(videoIdOf("not a url", server)).toBeNull();
    expect(videoIdOf(`${server}/w/0a1b2c`, null)).toBeNull();
    expect(videoIdOf(`${server}/w/0a1b2c`, "")).toBeNull();
  });
});

describe("chipOf", () => {
  it("shows Transcribing while scribe is pending or running, whatever the Review state", () => {
    for (const s of ["pending", "running"] as const) {
      expect(chipOf(state(s, null))).toEqual({ kind: "transcribing", label: "Transcribing", edited: false });
      expect(chipOf(state(s, "awaiting_review", true))?.kind).toBe("transcribing");
    }
  });

  it("shows Transcription failed when scribe failed", () => {
    expect(chipOf(state("failed", null))).toEqual({ kind: "failed", label: "Transcription failed", edited: false });
  });

  it("shows Awaiting review, marked edited only when a Correction exists", () => {
    expect(chipOf(state("done", "awaiting_review"))).toEqual({ kind: "awaiting", label: "Awaiting review", edited: false });
    expect(chipOf(state("done", "awaiting_review", true))).toEqual({ kind: "awaiting", label: "Awaiting review", edited: true });
  });

  it("shows Reviewed and Skipped, without the edited mark", () => {
    expect(chipOf(state("done", "reviewed", true))).toEqual({ kind: "reviewed", label: "Reviewed", edited: false });
    expect(chipOf(state("done", "skipped"))).toEqual({ kind: "skipped", label: "Skipped", edited: false });
  });

  it("shows nothing for a clip that was never held, has no scribe row, or got no answer", () => {
    expect(chipOf(state("done", null))).toBeNull();
    expect(chipOf(state(null, null))).toBeNull();
    expect(chipOf(undefined)).toBeNull();
  });

  it("shows a Review state even without a scribe row", () => {
    expect(chipOf(state(null, "reviewed"))?.kind).toBe("reviewed");
  });
});

describe("shouldPoll", () => {
  it("polls while at least one clip is Transcribing", () => {
    expect(shouldPoll([state("done", "reviewed"), state("pending", null)])).toBe(true);
    expect(shouldPoll([state("running", null)])).toBe(true);
  });

  it("stops once nothing is Transcribing, failed and awaiting clips included", () => {
    expect(shouldPoll([state("failed", null), state("done", "awaiting_review"), state("done", null)])).toBe(false);
    expect(shouldPoll([])).toBe(false);
  });
});

describe("hasTranscript", () => {
  it("is true once Scribe is done, whatever the Review state", () => {
    for (const r of ["awaiting_review", "reviewed", "skipped"] as const) {
      expect(hasTranscript(chipOf(state("done", r)) as NonNullable<ReturnType<typeof chipOf>>)).toBe(true);
    }
  });

  it("is false while Transcribing and after a failure", () => {
    expect(hasTranscript(chipOf(state("running", null)) as NonNullable<ReturnType<typeof chipOf>>)).toBe(false);
    expect(hasTranscript(chipOf(state("failed", null)) as NonNullable<ReturnType<typeof chipOf>>)).toBe(false);
  });
});
