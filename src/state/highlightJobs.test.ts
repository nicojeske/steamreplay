import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HighlightRecord, JobEvent } from "../bindings";
import type { JobEnd } from "../lib/jobs";
import { clippedBy, recordingClips } from "../lib/clipped";

const mocks = vi.hoisted(() => ({
  publishHighlight: vi.fn(),
  undoHighlightApprove: vi.fn(),
  getHighlights: vi.fn(),
  setFireshareLastPeople: vi.fn(),
  setFireshareGame: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));
const reviewStates = vi.hoisted(() => ({ refreshReviewStates: vi.fn() }));
vi.mock("./reviewStates", () => reviewStates);

import { confirmApprove, selectHighlight, selectSegment, uploadKept, useHighlights } from "./highlights";
import { useFireshare } from "./fireshare";
import { useToasts } from "./toasts";
import { useView } from "./view";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const flush = () => new Promise((r) => setTimeout(r, 0));

const record = (over: Partial<HighlightRecord> = {}): HighlightRecord => ({
  id: "h1",
  recording: "rec",
  segments: [{ startS: 10, endS: 20 }],
  kind: "funny",
  title: "Titel",
  reason: "why",
  rank: 3,
  status: "suggested",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  ...over,
});
const suggestion = record();
const kept = record({ status: "kept", segments: [{ startS: 12, endS: 18 }], title: "Ace!", clip: "/data/h1.mp4", people: ["anna"] });
const URL = "https://clips.example.com/w/abc";

/** A publish job the store started: its arguments, its events channel, and how to end it. */
type Job = { args: unknown[]; send: (e: JobEvent) => void; end: (e: JobEnd) => void };
let jobs: Job[] = [];

const toastTexts = () => useToasts.getState().toasts.map((t) => t.text);
const action = (text: string, label: string) => {
  const t = useToasts.getState().toasts.find((x) => x.text.startsWith(text));
  const a = t?.actions?.find((x) => x.label === label);
  if (!a) throw new Error(`no ${label} on “${text}” in ${JSON.stringify(toastTexts())}`);
  a.run();
};
const inFlight = () => useHighlights.getState().inFlight;

beforeEach(() => {
  jobs = [];
  for (const m of Object.values(mocks)) m.mockReset();
  reviewStates.refreshReviewStates.mockReset();
  mocks.publishHighlight.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => {
        const events = args[args.length - 1] as { onmessage: (e: JobEvent) => void };
        jobs.push({ args, send: (e) => events.onmessage(e), end: (e) => resolve({ status: "ok", data: e }) });
      }),
  );
  mocks.getHighlights.mockImplementation(() => ok({ records: [suggestion], gags: [] }));
  mocks.setFireshareLastPeople.mockReturnValue(ok(null));
  mocks.setFireshareGame.mockReturnValue(ok(null));
  useHighlights.setState({
    id: "rec",
    state: { kind: "ready", listing: { records: [suggestion], gags: [] } as never },
    selectedId: suggestion.id,
    approvingId: suggestion.id,
    inFlight: [],
    draft: null,
    edits: {},
  });
  useView.setState({ durationS: 100 });
  useView.getState().setSelection(12, 18);
  useFireshare.setState({ config: { url: "https://clips.example.com", hasToken: true } });
  useToasts.setState({ toasts: [] });
});

const approveWithUpload = (game?: number | null) =>
  confirmApprove(suggestion, "Ace!", { gameName: "Deadlock", people: ["anna"], ...(game !== undefined ? { game } : {}) });

describe("approving a suggestion runs one publish job", () => {
  it("asks for the approve and the upload with the picked game", () => {
    approveWithUpload(2);
    expect(mocks.publishHighlight).toHaveBeenCalledWith(
      "rec",
      "h1",
      { expected: "suggested", saved: { segments: [{ startS: 12, endS: 18 }], title: "Ace!" }, people: ["anna"] },
      { steamGame: "Deadlock", game: 2 },
      expect.any(String),
      expect.anything(),
    );
  });

  it("sends 0 for a picked “no game” and null when the picker didn't ask", () => {
    approveWithUpload(null);
    approveWithUpload();
    expect(mocks.publishHighlight.mock.calls.map((c) => c[3])).toEqual([
      { steamGame: "Deadlock", game: 0 },
      { steamGame: "Deadlock", game: null },
    ]);
  });

  it("asks for no upload without Fireshare", () => {
    confirmApprove(suggestion, "Ace!", null);
    expect(mocks.publishHighlight.mock.calls[0][3]).toBeNull();
  });

  it("keeps a running gag's member without uploading it, and its row can still upload it", async () => {
    const gags = [{ id: "g1", title: "Claw", members: ["h0", "h1"] }];
    useHighlights.setState({ state: { kind: "ready", listing: { records: [suggestion], gags } as never } });
    approveWithUpload(2);
    expect(mocks.publishHighlight.mock.calls[0][2]).toMatchObject({ people: ["anna"] });
    expect(mocks.publishHighlight.mock.calls[0][3]).toBeNull();
    // Remembered for the upload of the gag video.
    expect(mocks.setFireshareGame).toHaveBeenCalledWith("Deadlock", 2);
    jobs[0].end({ kind: "done", record: kept, export: null, upload: null });
    await flush();
    uploadKept(kept, "Deadlock");
    expect(mocks.publishHighlight.mock.calls[1][3]).toEqual({ steamGame: "Deadlock", game: null });
  });

  it("shows saving, then uploading, then the row is done and the review states refresh", async () => {
    approveWithUpload(2);
    const [job] = jobs;
    expect(toastTexts()).toEqual(["Saving “Ace!”…"]);
    job.send({ kind: "running", phase: "export", fraction: 0.5 });
    expect(inFlight()).toMatchObject([{ recording: "rec", id: "h1", phase: "saving", fraction: 0.5 }]);
    job.send({ kind: "running", phase: "upload", fraction: 0.25 });
    expect(inFlight()).toMatchObject([{ phase: "uploading", fraction: 0.25 }]);
    expect(toastTexts()).toEqual(["Approved “Ace!”"]);
    job.end({ kind: "done", record: { ...kept, fireshareUrl: URL }, export: null, upload: { videoId: "abc", url: URL, duplicate: false } });
    await flush();
    expect(inFlight()).toEqual([]);
    expect(reviewStates.refreshReviewStates).toHaveBeenCalled();
    expect(toastTexts()).toEqual(["Approved “Ace!”"]);
  });

  it("shows the segments and title being saved while it runs", () => {
    confirmApprove(suggestion, "Ace!", null);
    expect(inFlight()).toMatchObject([{ id: "h1", saved: { segments: [{ startS: 12, endS: 18 }], title: "Ace!" } }]);
  });

  it("says approved when the job ends kept without an upload", async () => {
    confirmApprove(suggestion, "Ace!", null);
    jobs[0].end({ kind: "done", record: kept, export: null, upload: null });
    await flush();
    expect(toastTexts()).toEqual(["Approved “Ace!”"]);
    expect(inFlight()).toEqual([]);
    expect(reviewStates.refreshReviewStates).not.toHaveBeenCalled();
  });

  it("drops events that arrive after the end", async () => {
    approveWithUpload(2);
    const [job] = jobs;
    job.end({ kind: "done", record: kept, export: null, upload: null });
    await flush();
    job.send({ kind: "running", phase: "upload", fraction: 0.9 });
    expect(inFlight()).toEqual([]);
  });

  it("offers Retry of the approve when the clip could not be saved", async () => {
    approveWithUpload(2);
    jobs[0].end({ kind: "failed", phase: "export", error: { kind: "ffmpeg", message: "ffmpeg couldn't write the clip." }, path: null });
    await flush();
    expect(toastTexts()).toEqual(["Could not save the clip of “Ace!”: ffmpeg couldn't write the clip."]);
    expect(inFlight()).toEqual([]);
    action("Could not save", "Retry");
    expect(mocks.publishHighlight).toHaveBeenCalledTimes(2);
    expect(mocks.publishHighlight.mock.calls[1].slice(0, 4)).toEqual(mocks.publishHighlight.mock.calls[0].slice(0, 4));
  });

  it("does nothing on Retry of the approve when the record is not the suggestion it was", async () => {
    approveWithUpload(2);
    jobs[0].end({ kind: "failed", phase: "export", error: { kind: "ffmpeg", message: "no encoder" }, path: null });
    await flush();
    // Meanwhile the record was approved some other way.
    mocks.getHighlights.mockImplementation(() => ok({ records: [kept], gags: [] }));
    await useHighlights.getState().load("rec");
    action("Could not save", "Retry");
    expect(mocks.publishHighlight).toHaveBeenCalledTimes(1);
  });

  it("offers Retry of the upload alone when the upload failed", async () => {
    approveWithUpload(2);
    jobs[0].send({ kind: "running", phase: "upload", fraction: 0 });
    jobs[0].end({ kind: "failed", phase: "upload", error: { kind: "fireshare", message: "refused" }, path: null });
    await flush();
    expect(toastTexts()).toEqual(["Approved “Ace!”", "Could not upload “Ace!” to Fireshare: fireshare: refused"]);
    action("Could not upload", "Retry");
    expect(mocks.publishHighlight.mock.calls[1].slice(0, 4)).toEqual(["rec", "h1", null, { steamGame: "Deadlock", game: null }]);
    expect(inFlight()).toMatchObject([{ id: "h1", phase: "uploading" }]);
  });
});

describe("Undo of an approve", () => {
  it("while saving hands the record to undo with its range and title before, and shows no more of the job", async () => {
    let undone: (r: HighlightRecord | null) => void = () => {};
    mocks.undoHighlightApprove.mockReturnValue(new Promise((resolve) => (undone = (r) => resolve({ status: "ok", data: r }))));
    approveWithUpload(2);
    const [job] = jobs;
    action("Saving", "Undo");
    expect(mocks.undoHighlightApprove).toHaveBeenCalledWith("rec", "h1", { segments: [{ startS: 10, endS: 20 }], title: "Titel" });
    // The job got as far as the upload before Undo cancelled it.
    job.send({ kind: "running", phase: "upload", fraction: 0 });
    job.end({ kind: "cancelled" });
    undone(null);
    await flush();
    expect(toastTexts()).not.toContain("Approved “Ace!”");
    expect(useToasts.getState().toasts.filter((t) => t.kind === "error")).toEqual([]);
    expect(inFlight()).toEqual([]);
    expect(useHighlights.getState().selectedId).toBe("h1");
    expect(useView.getState()).toMatchObject({ inS: 10, outS: 20 });
  });

  it("after the upload says the video is still on Fireshare", async () => {
    mocks.undoHighlightApprove.mockReturnValue(ok(record({ fireshareUrl: URL })));
    approveWithUpload(2);
    jobs[0].end({ kind: "done", record: { ...kept, fireshareUrl: URL }, export: null, upload: { videoId: "abc", url: URL, duplicate: false } });
    await flush();
    action("Approved", "Undo");
    await flush();
    expect(toastTexts()).toContain("Undone; “Ace!” is still on Fireshare");
  });
});

describe("Upload from a kept row", () => {
  beforeEach(() => {
    useHighlights.setState({ state: { kind: "ready", listing: { records: [kept], gags: [] } as never } });
  });

  it("runs the publish job from the upload step with the remembered game", () => {
    uploadKept(kept, "Deadlock");
    expect(mocks.publishHighlight.mock.calls[0].slice(0, 4)).toEqual(["rec", "h1", null, { steamGame: "Deadlock", game: null }]);
    expect(inFlight()).toMatchObject([{ id: "h1", phase: "uploading", fraction: 0 }]);
  });

  it("does nothing while the record is already uploading", () => {
    uploadKept(kept, "Deadlock");
    uploadKept(kept, "Deadlock");
    expect(mocks.publishHighlight).toHaveBeenCalledTimes(1);
  });

  it("says so when the record was no longer kept", async () => {
    uploadKept(kept, "Deadlock");
    jobs[0].end({ kind: "done", record: record({ status: "ignored" }), export: null, upload: null });
    await flush();
    expect(toastTexts()).toEqual(["Not uploading: the highlight is no longer kept"]);
    expect(inFlight()).toEqual([]);
  });
});

describe("approving a suggestion with segments", () => {
  const gag = record({
    segments: [
      { startS: 100, endS: 130 },
      { startS: 150, endS: 170 },
    ],
  });

  beforeEach(() => {
    mocks.getHighlights.mockImplementation(() => ok({ records: [gag], gags: [] }));
    useHighlights.setState({ state: { kind: "ready", listing: { records: [gag], gags: [] } as never } });
    useView.setState({ durationS: 1000 });
  });

  it("saves every segment, with the payoff as trimmed", () => {
    selectHighlight(gag);
    selectSegment(gag, 1);
    useView.getState().dragSelection(152, 165);
    confirmApprove(gag, "Feed", null);
    expect(mocks.publishHighlight.mock.calls[0][2]).toEqual({
      expected: "suggested",
      saved: {
        segments: [
          { startS: 100, endS: 130 },
          { startS: 152, endS: 165 },
        ],
        title: "Feed",
      },
      people: [],
    });
  });

  it("puts the earlier segments and title back on Undo", async () => {
    mocks.undoHighlightApprove.mockReturnValue(ok({ ...gag }));
    selectSegment(gag, 1);
    useView.getState().dragSelection(152, 165);
    confirmApprove(gag, "Feed", null);
    action("Saving", "Undo");
    expect(mocks.undoHighlightApprove).toHaveBeenCalledWith("rec", "h1", { segments: gag.segments, title: "Titel" });
    await flush();
    expect(useHighlights.getState()).toMatchObject({ selectedId: "h1", draft: { segments: gag.segments, active: null } });
    expect(useView.getState()).toMatchObject({ inS: 100, outS: 170, skips: [{ fromS: 130, toS: 150 }] });
  });
});

describe("an approval counts as a clip until the listing has its record", () => {
  const after = record({ status: "kept", segments: [{ startS: 12, endS: 18 }], title: "Ace!", clip: "/data/h1.mp4" });
  const listing = (r: HighlightRecord) => ({ records: [r], gags: [] });
  /** The names a moment in the approved range is clipped by, as the marks and the export question see it. */
  const clippedNames = () => {
    const { state, inFlight: approvals } = useHighlights.getState();
    const records = state.kind === "ready" ? state.listing.records : [];
    return clippedBy([{ startS: 12, endS: 18 }], recordingClips("rec", { records, approvals, logged: [], jobs: [] }));
  };
  /** Holds back the next readings of the highlights file; the returned function answers them with `r`. */
  const holdListing = () => {
    const waiting: ((v: unknown) => void)[] = [];
    mocks.getHighlights.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    return async (r: HighlightRecord) => {
      for (const resolve of waiting.splice(0)) resolve({ status: "ok", data: listing(r) });
      await flush();
    };
  };
  const done: JobEnd = { kind: "done", record: after, export: null, upload: null };

  it("with an upload, while the kept record is read as the upload starts", async () => {
    const answer = holdListing();
    approveWithUpload();
    jobs[0].send({ kind: "running", phase: "upload", fraction: 0 });
    expect(clippedNames()).toEqual(["Ace! (in progress)"]);
    await answer(after);
    expect(clippedNames()).toEqual(["Ace!"]);
  });

  it("without an upload, while the kept record is read as the job ends", async () => {
    const answer = holdListing();
    confirmApprove(suggestion, "Ace!", null);
    jobs[0].end(done);
    await flush();
    expect(clippedNames()).toEqual(["Ace! (in progress)"]);
    await answer(after);
    expect(clippedNames()).toEqual(["Ace!"]);
    expect(inFlight()).toEqual([]);
  });

  it("not once it failed or was cancelled, also before the file is read again", async () => {
    for (const end of [{ kind: "failed", phase: "export", error: { kind: "io", message: "x" }, path: null }, { kind: "cancelled" }] as JobEnd[]) {
      useHighlights.setState({ inFlight: [] });
      useHighlights.setState({ state: { kind: "ready", listing: listing(suggestion) as never }, selectedId: suggestion.id, draft: null });
      useView.getState().setSelection(12, 18);
      jobs = [];
      holdListing();
      confirmApprove(suggestion, "Ace!", null);
      jobs[0].end(end);
      await flush();
      expect(clippedNames()).toBeNull();
    }
  });

  it("not once Undo is pressed", () => {
    holdListing();
    mocks.undoHighlightApprove.mockReturnValue(new Promise(() => {}));
    approveWithUpload();
    jobs[0].send({ kind: "running", phase: "upload", fraction: 0 });
    action("Approved", "Undo");
    expect(clippedNames()).toBeNull();
  });
});
