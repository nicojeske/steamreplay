import { describe, expect, it } from "vitest";
import { ORIGINAL_OPTS } from "../bindings";
import type { ExportedClip_Serialize as ExportedClip, HighlightRecord, Segment } from "../bindings";
import type { Job, JobStatus } from "../state/exports";
import type { InFlight } from "../state/highlights";
import { clippedBy, recordingClips, type ClipSources } from "./clipped";

const span = (startS: number, endS: number): Segment => ({ startS, endS });

const logged = (segments: Segment[], over: Partial<ExportedClip> = {}): ExportedClip => ({
  path: "/clips/a.mp4",
  name: "Ace",
  gameName: "Game",
  inS: segments[0].startS,
  outS: segments[segments.length - 1].endS,
  segments,
  mode: "fast",
  sizeBytes: 1000,
  finishedAt: "2026-12-12T20:00:00+01:00",
  hasTracks: false,
  removedFromRecent: false,
  ...over,
});

const kept = (over: Partial<HighlightRecord> = {}): HighlightRecord => ({
  id: "h1",
  recording: "rec",
  segments: [span(10, 20)],
  kind: "funny",
  title: "Hat",
  reason: "why",
  rank: 3,
  status: "kept",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  clip: "/data/h1.mp4",
  ...over,
});

const approval = (over: Partial<InFlight> = {}): InFlight => ({
  recording: "rec",
  id: "h1",
  jobId: "p1",
  title: "Hat!",
  phase: "saving",
  fraction: 0.5,
  saved: { segments: [span(10, 20)], title: "Hat!" },
  ...over,
});

const job = (status: JobStatus, name: string | null = "Jump", sessionId = "rec"): Job => ({
  jobId: "j1",
  gameName: "Game",
  export: { sessionId, offsetS: 0, segments: [span(10, 20)], name, dir: null, opts: ORIGINAL_OPTS, preset: "original", hasTracks: false },
  path: null,
  upload: null,
  defaultTitle: "t",
  label: "Original quality",
  status,
});
const running = (phase: "export" | "upload"): JobStatus => ({ kind: "running", phase, fraction: 0.4 });

/** The clips recording `rec` has by `sources` that clip `range`; `null`: it isn't clipped. */
const names = (range: Segment | Segment[], sources: Partial<ClipSources>) =>
  clippedBy([range].flat(), recordingClips("rec", { records: [], approvals: [], logged: [], jobs: [], ...sources }));

describe("the half that makes a moment clipped", () => {
  it("is reached at exactly half, not below", () => {
    expect(names(span(10, 20), { logged: [logged([span(5, 15)])] })).toEqual(["Ace"]);
    expect(names(span(10, 20), { logged: [logged([span(5, 14.9)])] })).toBeNull();
  });

  it("is reached at exactly half also where the times don't add up exactly in floating point", () => {
    // 0.1 + 0.2 territory: 0.7 - 0.4 is a little less than 0.3.
    expect(names(span(0.4, 1), { logged: [logged([span(0.4, 0.7)])] })).toEqual(["Ace"]);
  });

  it("is reached by a clip trimmed tighter than the moment, not by one that only touches it", () => {
    expect(names(span(10, 20), { logged: [logged([span(12, 18)])] })).toEqual(["Ace"]);
    expect(names(span(10, 20), { logged: [logged([span(20, 40)])] })).toBeNull();
    expect(names(span(10, 20), { logged: [logged([span(18, 40)])] })).toBeNull();
  });

  it("is never reached without clips", () => {
    expect(names(span(10, 20), {})).toBeNull();
    expect(names(span(10, 10), {})).toBeNull();
  });

  it("doesn't count what was cut out of a clip", () => {
    expect(names(span(10, 20), { logged: [logged([span(0, 11), span(19, 30)])] })).toBeNull();
  });

  it("adds up several clips, and counts footage that is in two of them once", () => {
    const first = logged([span(8, 13)], { name: "First" });
    expect(names(span(10, 20), { logged: [first, logged([span(18, 25)], { name: "Second" })] })).toEqual(["First", "Second"]);
    expect(names(span(10, 20), { logged: [first, logged([span(9, 13.5)], { name: "Second" })] })).toBeNull();
  });

  it("is measured inside the segments of a selection of several", () => {
    const selection = [span(10, 14), span(30, 36)];
    expect(names(selection, { logged: [logged([span(31, 40)])] })).toEqual(["Ace"]);
    // The crossfade between them takes nothing off the 5 s it needs.
    expect(names(selection, { logged: [logged([span(31.05, 40)])] })).toBeNull();
    // All of what the selection leaves out, and too little of what it plays.
    expect(names(selection, { logged: [logged([span(12, 32)])] })).toBeNull();
  });
});

describe("the names", () => {
  it("are those of the clips with a part of the moment, in time order", () => {
    const clips = [
      logged([span(17, 40)], { name: "Late" }),
      logged([span(20, 30)], { name: "After" }),
      logged([span(5, 16)], { name: "Early" }),
      logged([span(0, 9), span(21, 25)], { name: "Around" }),
    ];
    expect(names(span(10, 20), { logged: clips })).toEqual(["Early", "Late"]);
  });

  it("order clips of every kind by time", () => {
    const sources = {
      records: [kept({ segments: [span(16, 18)] })],
      approvals: [approval({ id: "h2", saved: { segments: [span(12, 13)], title: "Bow" } })],
      logged: [logged([span(14, 15)])],
      jobs: [job({ kind: "queued" })],
    };
    expect(names(span(10, 20), sources)).toEqual(["Jump (in progress)", "Bow (in progress)", "Ace", "Hat"]);
  });

  it("fall back to the range, also of one still being made", () => {
    const unnamed = logged([span(10, 20)], { name: null, path: "C:\\clips\\Game 12.mp4" });
    expect(names(span(10, 20), { logged: [unnamed], jobs: [job({ kind: "queued" }, null)] })).toEqual(["0:10–0:20", "0:10–0:20 (in progress)"]);
  });

  it("have a highlight once that is kept while its approval still runs", () => {
    expect(names(span(10, 20), { records: [kept()], approvals: [approval()] })).toEqual(["Hat"]);
  });
});

describe("what counts as a clip of the recording", () => {
  const moment = span(10, 20);

  it("is a kept highlight with its saved segments, not a pending or ignored suggestion", () => {
    expect(names(moment, { records: [kept()] })).toEqual(["Hat"]);
    expect(names(moment, { records: [kept({ segments: [span(10, 12), span(18, 30)] })] })).toBeNull();
    expect(names(moment, { records: [kept({ status: "suggested" }), kept({ id: "h2", status: "ignored" })] })).toBeNull();
  });

  it("is an approval still being saved, with the segments and title being saved", () => {
    const pending = kept({ status: "suggested", segments: [span(100, 110)], clip: null });
    expect(names(moment, { records: [pending], approvals: [approval()] })).toEqual(["Hat! (in progress)"]);
    expect(names(span(100, 110), { records: [pending], approvals: [approval()] })).toBeNull();
  });

  it("is an approval that is uploading already, until the record is kept", () => {
    expect(names(moment, { approvals: [approval({ phase: "uploading" })] })).toEqual(["Hat! (in progress)"]);
    expect(names(moment, { records: [kept()], approvals: [approval({ phase: "uploading" })] })).toEqual(["Hat"]);
  });

  it("is no approval that was undone, and no upload of a highlight", () => {
    expect(names(moment, { approvals: [approval({ undone: true })] })).toBeNull();
    expect(names(moment, { approvals: [approval({ phase: "uploading", saved: undefined })] })).toBeNull();
  });

  it("is every logged clip, also one hidden from Recent exports", () => {
    expect(names(moment, { logged: [logged([moment], { removedFromRecent: true })] })).toEqual(["Ace"]);
  });

  it("is a queued or running export with its requested segments", () => {
    expect(names(moment, { jobs: [job({ kind: "queued" })] })).toEqual(["Jump (in progress)"]);
    expect(names(moment, { jobs: [job(running("export"))] })).toEqual(["Jump (in progress)"]);
  });

  it("is no export that ended, no upload of a file, and none in its upload phase, which the logged clip stands for", () => {
    const ended = [
      job({ kind: "failed", message: "x", path: null }),
      job({ kind: "cancelled" }),
      job({ kind: "done", path: "/a.mp4", result: null, upload: null }),
      { ...job({ kind: "queued" }), export: null, path: "/a.mp4" },
      job(running("upload")),
    ];
    expect(names(moment, { jobs: ended })).toBeNull();
    expect(names(moment, { jobs: ended, logged: [logged([moment])] })).toEqual(["Ace"]);
  });

  it("is an export that wrote its file, until the logged clip is read", () => {
    const written = "/videos/jump.mp4";
    const result = { path: written } as never;
    const jobs = [
      job({ kind: "done", path: written, result, upload: null }),
      job({ kind: "running", phase: "upload", fraction: 0, file: written }),
      job({ kind: "failed", message: "refused", path: written }),
    ];
    for (const j of jobs) {
      expect(names(moment, { jobs: [j] })).toEqual(["Jump"]);
      expect(names(moment, { jobs: [j], logged: [logged([moment], { path: written })] })).toEqual(["Ace"]);
    }
  });

  it("is nothing of another recording", () => {
    const others = {
      records: [kept({ recording: "other" })],
      approvals: [approval({ recording: "other" })],
      jobs: [job({ kind: "queued" }, "Jump", "other")],
    };
    expect(names(moment, others)).toBeNull();
  });
});
