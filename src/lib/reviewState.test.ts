import { describe, expect, it } from "vitest";
import type { ClipReviewState, ReviewState, StepStatus, UploadedClip } from "../bindings";
import { chipOf, entryOfUrl, groupQueue, hasTranscript, nextToReview, queueOf, shouldPoll, videoIdOf } from "./reviewState";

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

describe("groupQueue", () => {
  const items = ["a", "b", "c", "d", "e"].map((videoId) => ({ videoId }));
  const answers = new Map<string, ClipReviewState>([
    ["a", state("done", "awaiting_review", false, "a")],
    ["b", state("failed", null, false, "b")],
    ["c", state("done", "reviewed", false, "c")],
    ["d", state("running", null, false, "d")],
    // "e" got no answer
  ]);

  it("groups Awaiting review and Transcription failed, in the order given", () => {
    const g = groupQueue(items, answers);
    expect(g.awaiting.map((i) => i.videoId)).toEqual(["a"]);
    expect(g.failed.map((i) => i.videoId)).toEqual(["b"]);
  });

  it("keeps clips that are being transcribed out of the queue", () => {
    const g = groupQueue(items, answers);
    expect([...g.awaiting, ...g.failed].some((i) => i.videoId === "d")).toBe(false);
  });

  it("is empty with no answers", () => {
    expect(groupQueue(items, new Map())).toEqual({ awaiting: [], failed: [] });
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

describe("queueOf", () => {
  const server = "https://clips.example.com";
  const up = (id: string, exists: boolean): UploadedClip => ({
    kind: "export",
    recording: "rec",
    title: id,
    clipPath: exists ? `/x/${id}.mp4` : null,
    exists,
    url: `${server}/w/${id}`,
  });
  const states = new Map([
    ["aa", state("done", "awaiting_review", false, "aa")],
    ["bb", state("failed", null, false, "bb")],
    ["cc", state("done", "reviewed", false, "cc")],
    ["dd", state("done", "awaiting_review", false, "dd")],
  ]);

  it("groups the uploads by queue, with video id and whether the local file is there", () => {
    const q = queueOf([up("aa", true), up("bb", true), up("cc", true), up("dd", false), up("ee", true)], states, server);
    expect(q.awaiting.map((e) => [e.videoId, e.exists])).toEqual([["aa", true], ["dd", false]]);
    expect(q.failed.map((e) => e.videoId)).toEqual(["bb"]);
  });

  it("lists a clip uploaded twice once, and nothing with no server", () => {
    expect(queueOf([up("aa", true), up("aa", true)], states, server).awaiting).toHaveLength(1);
    expect(queueOf([up("aa", true)], states, null)).toEqual({ awaiting: [], failed: [] });
  });
});

describe("nextToReview", () => {
  const server = "https://clips.example.com";
  const up = (id: string, exists = true): UploadedClip => ({
    kind: "export",
    recording: "rec",
    title: id,
    clipPath: exists ? `/x/${id}.mp4` : null,
    exists,
    url: `${server}/w/${id}`,
  });
  const awaiting = (id: string) => [id, state("done", "awaiting_review", false, id)] as const;
  const states = new Map([
    awaiting("a1"),
    awaiting("a2"), // its file is gone
    ["a3", state("failed", null, false, "a3")],
    ["a4", state("done", "reviewed", false, "a4")],
    awaiting("a5"),
  ]);
  const uploads = [up("a1"), up("a2", false), up("a3"), up("a4"), up("a5")];
  const next = (videoId: string, list = uploads, s = states) => nextToReview(list, s, server, videoId)?.videoId ?? null;

  it("is the next clip of the queue, passing over clips that can't be edited here", () => {
    expect(next("a1")).toBe("a5");
    expect(next("a4")).toBe("a5");
  });

  it("goes back to the top after the last clip, while any is left", () => {
    expect(next("a5")).toBe("a1");
  });

  it("is nothing once only the open clip and uneditable ones are left", () => {
    const rest = uploads.filter((u) => u.title !== "a5");
    // The open clip may still count as awaiting: the states are read again after the review.
    expect(next("a1", rest)).toBeNull();
    expect(next("a4", [up("a4"), up("a2", false), up("a3")])).toBeNull();
  });

  it("is the first of the queue for a clip that isn't in it", () => {
    expect(next("ffff")).toBe("a1");
  });

  it("is nothing with no server connected", () => {
    expect(nextToReview(uploads, states, null, "a1")).toBeNull();
  });
});

describe("entryOfUrl", () => {
  const server = "https://clips.example.com";
  const up = (id: string, exists: boolean): UploadedClip => ({
    kind: "highlight",
    recording: "rec",
    title: id,
    clipPath: exists ? `/x/${id}.mp4` : null,
    exists,
    url: `${server}/w/${id}`,
  });

  it("finds the upload behind a share link, local file or not", () => {
    const uploads = [up("aa", true), up("bb", false)];
    expect(entryOfUrl(uploads, `${server}/w/bb/`, server)).toMatchObject({ videoId: "bb", exists: false, title: "bb" });
    expect(entryOfUrl(uploads, `${server}/w/aa`, server)?.clipPath).toBe("/x/aa.mp4");
  });

  it("is null for a foreign link, an unknown clip or no server", () => {
    const uploads = [up("aa", true)];
    expect(entryOfUrl(uploads, "https://other.example/w/aa", server)).toBeNull();
    expect(entryOfUrl(uploads, `${server}/w/cc`, server)).toBeNull();
    expect(entryOfUrl(uploads, `${server}/w/aa`, null)).toBeNull();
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
