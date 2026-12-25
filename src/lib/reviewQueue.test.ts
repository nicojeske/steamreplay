import { describe, expect, it } from "vitest";
import type { ClipReviewState, QueuedClip, ReviewState, StepStatus, UploadedClip } from "../bindings";
import { areReviewing, entryOfUrl, leftToReview, listedEntries, nextClip, othersHaveTheRest, reviewQueue, type QueueSource } from "./reviewQueue";

const SERVER = "https://clips.example.com";

/** A clip as Fireshare's queue lists it; `day`: since when it waits. */
const waiting = (videoId: string, day: number, patch: Partial<QueuedClip> = {}): QueuedClip => ({
  videoId,
  url: `${SERVER}/w/${videoId}`,
  title: `title ${videoId}`,
  uploader: "Tim",
  own: false,
  game: "Deadlock",
  duration: 31.5,
  heldAt: `2026-12-${String(day).padStart(2, "0")}T10:00:00.123456+00:00`,
  hasCorrection: false,
  reviewing: [],
  ...patch,
});
const mine = (videoId: string, day: number, patch: Partial<QueuedClip> = {}) => waiting(videoId, day, { own: true, uploader: "Nico", ...patch });

const upload = (videoId: string, exists = true, patch: Partial<UploadedClip> = {}): UploadedClip => ({
  kind: "export",
  recording: "rec",
  title: `ledger ${videoId}`,
  clipPath: `/x/${videoId}.mp4`,
  exists,
  url: `${SERVER}/w/${videoId}`,
  ...patch,
});

const state = (videoId: string, scribeStatus: StepStatus | null, reviewState: ReviewState | null, hasCorrection = false): ClipReviewState => ({ videoId, scribeStatus, reviewState, hasCorrection });
const awaiting = (videoId: string) => state(videoId, "done", "awaiting_review");

const source = (patch: Partial<QueueSource>): QueueSource => ({ server: SERVER, uploads: [], states: new Map(), waiting: [], ...patch });
const statesOf = (...states: ClipReviewState[]) => new Map(states.map((s) => [s.videoId, s]));

const shown = (s: QueueSource) => reviewQueue(s).groups.map((g) => [g.title, g.entries.map((e) => e.videoId)]);

describe("the queue from Fireshare", () => {
  it("has my clips first, then the others', each longest waiting first", () => {
    expect(shown(source({ waiting: [waiting("a1", 1), mine("b2", 2), waiting("c3", 3), mine("d4", 4)] }))).toEqual([
      ["My clips", ["b2", "d4"]],
      ["From others", ["a1", "c3"]],
    ]);
  });

  it("leaves out a group without clips", () => {
    expect(shown(source({ waiting: [waiting("a1", 1)] }))).toEqual([["From others", ["a1"]]]);
    expect(shown(source({ waiting: [] }))).toEqual([]);
  });

  it("counts the clips of both groups, not those whose transcription failed", () => {
    const failed = { uploads: [upload("ff")], states: statesOf(state("ff", "failed", null)) };
    expect(reviewQueue(source({ waiting: [waiting("a1", 1), mine("b2", 2), waiting("c3", 3)], ...failed })).count).toBe(3);
  });

  it("says of a clip what Fireshare says of it", () => {
    const [{ entries }] = reviewQueue(source({ waiting: [waiting("a1", 1, { hasCorrection: true })] })).groups;
    expect(entries[0]).toMatchObject({
      videoId: "a1",
      url: `${SERVER}/w/a1`,
      title: "title a1",
      uploader: "Tim",
      own: false,
      game: "Deadlock",
      duration: 31.5,
      edited: true,
      recording: null,
      clipPath: null,
    });
  });

  it("names who has a clip open, which still counts as waiting", () => {
    const queue = reviewQueue(source({ waiting: [waiting("a1", 1, { reviewing: ["Ana", "Ben"] }), waiting("b2", 2)] }));
    expect(queue.groups[0].entries.map((e) => e.reviewing)).toEqual([["Ana", "Ben"], []]);
    expect(queue.count).toBe(2);
  });

  it("adds the recording and the file of a clip uploaded from this PC", () => {
    const of = (u: UploadedClip[]) => reviewQueue(source({ waiting: [mine("a1", 1)], uploads: u })).groups[0].entries[0];
    expect(of([upload("a1")])).toMatchObject({ title: "title a1", recording: "rec", clipPath: "/x/a1.mp4" });
    expect(of([upload("a1", false)])).toMatchObject({ recording: "rec", clipPath: null });
    expect(of([upload("a1", true, { url: "https://other.example/w/a1" })])).toMatchObject({ recording: null, clipPath: null });
  });

  it("takes the upload whose file is there when a clip was uploaded twice", () => {
    const uploads = [upload("a1", false), upload("a1", true, { clipPath: "/y/again.mp4" })];
    expect(reviewQueue(source({ waiting: [mine("a1", 1)], uploads })).groups[0].entries[0].clipPath).toBe("/y/again.mp4");
  });

  it("names a clip without a title as this PC does, else as untitled", () => {
    const title = (uploads: UploadedClip[]) => reviewQueue(source({ waiting: [mine("a1", 1, { title: null })], uploads })).groups[0].entries[0].title;
    expect(title([upload("a1")])).toBe("ledger a1");
    expect(title([])).toBe("Untitled clip");
  });

  it("lists as failed only uploads from this PC", () => {
    const queue = reviewQueue(source({ waiting: [waiting("a1", 1)], uploads: [upload("ff"), upload("ee")], states: statesOf(state("ff", "failed", null), state("99", "failed", null), awaiting("ee")) }));
    expect(queue.failed.map((e) => e.videoId)).toEqual(["ff"]);
  });
});

describe("the queue of a Fireshare that doesn't let a token read it", () => {
  const states = statesOf(awaiting("aa"), state("bb", "failed", null), state("cc", "done", "reviewed"), state("dd", "done", "awaiting_review", true), state("99", "running", null));
  const uploads = [upload("aa"), upload("bb"), upload("cc"), upload("dd", false), upload("ee"), upload("99")];

  it("is this PC's uploads awaiting review, in the ledger's order", () => {
    const queue = reviewQueue(source({ waiting: null, uploads, states }));
    expect(queue.groups.map((g) => g.title)).toEqual(["Awaiting review"]);
    expect(queue.groups[0].entries.map((e) => [e.videoId, e.title, e.clipPath, e.edited])).toEqual([
      ["aa", "ledger aa", "/x/aa.mp4", false],
      ["dd", "ledger dd", null, true],
    ]);
    expect(queue.failed.map((e) => e.videoId)).toEqual(["bb"]);
    expect(queue.count).toBe(2);
  });

  it("lists a clip uploaded twice once, and nothing with no server", () => {
    expect(reviewQueue(source({ waiting: null, uploads: [upload("aa"), upload("aa")], states })).count).toBe(1);
    expect(reviewQueue(source({ waiting: null, uploads, states, server: null }))).toMatchObject({ groups: [], failed: [], count: 0 });
  });
});

describe("nextClip", () => {
  const all = [mine("a1", 1), waiting("b1", 1), mine("a2", 5), waiting("b2", 6)]; // my a1, a2, then b1, b2
  const queueOf = (clips: QueuedClip[]) => reviewQueue(source({ waiting: clips }));
  const entry = (videoId: string) => queueOf(all).groups.flatMap((g) => g.entries).find((e) => e.videoId === videoId)!;
  const next = (videoId: string, clips = all) => nextClip(queueOf(clips), entry(videoId))?.videoId ?? null;
  const without = (...gone: string[]) => all.filter((c) => !gone.includes(c.videoId));

  it("follows the list, from my clips on to the others'", () => {
    expect(next("a1")).toBe("a2");
    expect(next("a2")).toBe("b1");
    expect(next("b1")).toBe("b2");
  });

  it("goes back to the top after the last clip", () => {
    expect(next("b2")).toBe("a1");
  });

  it("goes on from where a clip stood that is no longer listed", () => {
    expect(next("a1", without("a1"))).toBe("a2");
    expect(next("a2", without("a2"))).toBe("b1");
    expect(next("b1", without("b1", "a1"))).toBe("b2");
    expect(next("b2", without("b2"))).toBe("a1");
  });

  it("is nothing once only the clip itself is listed, or none", () => {
    expect(next("a1", [all[0]])).toBeNull();
    expect(next("a1", [])).toBeNull();
  });

  const taken = (...ids: string[]) => all.map((c) => (ids.includes(c.videoId) ? { ...c, reviewing: ["Ana"] } : c));

  it("passes over clips others have open", () => {
    expect(next("a1", taken("a2"))).toBe("b1");
    expect(next("a1", taken("a2", "b1"))).toBe("b2");
    expect(next("b1", taken("b2"))).toBe("a1");
    expect(next("a2", taken("b1").filter((c) => c.videoId !== "a2"))).toBe("b2");
  });

  it("goes on also when someone joined the open clip", () => {
    expect(next("a1", taken("a1"))).toBe("a2");
  });

  it("is nothing when others have every other clip, which is not the same as none left", () => {
    const rest = (clips: QueuedClip[]) => [next("a1", clips), othersHaveTheRest(queueOf(clips), entry("a1"))];
    expect(rest(taken("a2", "b1", "b2"))).toEqual([null, true]);
    expect(rest(taken("a2", "b1", "b2").slice(1))).toEqual([null, true]);
    expect(rest(taken("a2", "b1"))).toEqual(["b2", false]);
    expect(rest(taken("a1").slice(0, 1))).toEqual([null, false]);
    expect(rest([])).toEqual([null, false]);
  });

  it("includes clips whose file isn't on this PC", () => {
    const uploads = [upload("a1"), upload("a2", false), upload("a3")];
    const queue = reviewQueue(source({ waiting: null, uploads, states: statesOf(awaiting("a1"), awaiting("a2"), awaiting("a3")) }));
    expect(nextClip(queue, queue.groups[0].entries[0])?.videoId).toBe("a2");
  });

  it("follows the ledger's order without Fireshare's queue, also from a clip reviewed by now", () => {
    const uploads = ["a1", "a2", "a3"].map((id) => upload(id));
    const before = source({ waiting: null, uploads, states: statesOf(awaiting("a1"), awaiting("a2"), awaiting("a3")) });
    const [, second] = reviewQueue(before).groups[0].entries;
    const after = reviewQueue({ ...before, states: statesOf(awaiting("a1"), state("a2", "done", "reviewed"), awaiting("a3")) });
    expect(nextClip(after, second)?.videoId).toBe("a3");
  });
});

it("areReviewing names everyone who has a clip open", () => {
  expect(areReviewing(["Tim"])).toBe("Tim is reviewing");
  expect(areReviewing(["Tim", "Ana"])).toBe("Tim and Ana are reviewing");
  expect(areReviewing(["Tim", "Ana", "Ben"])).toBe("Tim, Ana and Ben are reviewing");
});

describe("entryOfUrl", () => {
  const find = (patch: Partial<QueueSource>, url: string) => entryOfUrl(reviewQueue(source(patch)), url, SERVER);

  it("finds the upload behind a share link, local file or not", () => {
    const uploads = [upload("aa"), upload("bb", false)];
    expect(find({ uploads }, `${SERVER}/w/bb/`)).toMatchObject({ videoId: "bb", title: "ledger bb", recording: "rec", clipPath: null });
    expect(find({ uploads }, `${SERVER}/w/aa`)?.clipPath).toBe("/x/aa.mp4");
  });

  it("is the queue's entry while the clip is listed, so Next clip goes on from its place", () => {
    const entry = find({ uploads: [upload("aa")], waiting: [waiting("aa", 1), waiting("bb", 2)] }, `${SERVER}/w/aa`);
    expect(entry).toMatchObject({ title: "title aa", uploader: "Tim", own: false, clipPath: "/x/aa.mp4" });
  });

  it("is null for a foreign link, a clip not uploaded from this PC or no server", () => {
    const from = { uploads: [upload("aa")], waiting: [waiting("cc", 1)] };
    expect(find(from, "https://other.example/w/aa")).toBeNull();
    expect(find(from, `${SERVER}/w/cc`)).toBeNull();
    expect(entryOfUrl(reviewQueue(source(from)), `${SERVER}/w/aa`, null)).toBeNull();
  });
});

describe("leftToReview", () => {
  const queue = reviewQueue(source({ waiting: [waiting("a1", 1), waiting("a2", 2)] }));
  const [first] = listedEntries(queue);

  it("counts the open clip until it is reviewed, also while it is still listed", () => {
    expect(leftToReview(queue, first, false)).toBe(2);
    expect(leftToReview(queue, first, true)).toBe(1);
  });

  it("takes nothing off for a reviewed clip the list has dropped", () => {
    expect(leftToReview(reviewQueue(source({ waiting: [waiting("a2", 2)] })), first, true)).toBe(1);
  });
});
