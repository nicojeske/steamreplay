// The oldest footage of the open recording is trimmed: everything the app holds of it stays on its footage.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportedClip_Serialize as ExportedClip, HighlightRecord, Segment } from "../bindings";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getHighlights: vi.fn(),
  getHighlightCounts: vi.fn(),
  getExportedClips: vi.fn(),
  getLoggedClips: vi.fn(),
  getRecentExports: vi.fn(),
  defaultExportDir: vi.fn(),
  runExportJob: vi.fn(),
  publishHighlight: vi.fn(),
  undoHighlightApprove: vi.fn(),
  ignoreHighlight: vi.fn(),
}));
vi.mock("../bindings", () => ({ CROSSFADE_S: 0.3, commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage = () => {};
  },
}));

const { useExportedClips } = await import("./exportedClips");
const { useExports } = await import("./exports");
const { confirmApprove, currentRecords, isChanged, openApproveFor, savedSegments, selectHighlight, selectSegment, shownSegments, stepSegments, useHighlights } =
  await import("./highlights");
const { loadRecentExports } = await import("./jobs");
const { readRecording } = await import("./openRecording");
const { useRecentExports } = await import("./recentExports");
const { useToasts } = await import("./toasts");
const { TRIMMED, videoStart } = await import("./videoStart");
const { useView } = await import("./view");

const ok = (data: unknown) => Promise.resolve({ status: "ok", data });
const seg = (startS: number, endS: number): Segment => ({ startS, endS });
const flush = () => new Promise((resolve) => setTimeout(resolve));

const REC = "1/bg/rec";
/** What is on disk: the offset of the footage, and times from the recording's start. */
let offsetS = 0;
let stored: HighlightRecord[] = [];

const record = (id: string, ...segments: Segment[]): HighlightRecord => ({
  id,
  recording: REC,
  segments,
  kind: "funny",
  title: id,
  reason: "r",
  rank: 3,
  status: "suggested",
  model: "m",
  createdAt: "2026-10-16T10:00:00+02:00",
});
const at = (segments: readonly Segment[], offset: number) => segments.map((s) => seg(s.startS - offset, s.endS - offset));

/** Reads the recording as `loadRecordings` does, its footage starting at `offset`. */
async function read(offset: number) {
  offsetS = offset;
  (await readRecording(REC)).show();
}
const trim = read;

const rec = (id: string) => currentRecords().find((r) => r.id === id)!;
const view = () => useView.getState();
const says = () => useToasts.getState().toasts.map((t) => t.text);

beforeEach(async () => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getHighlightCounts.mockImplementation(() => ok({}));
  mocks.getSession.mockImplementation(() => ok({ summary: { id: REC, durationS: 1000 - offsetS }, offsetS }));
  mocks.getHighlights.mockImplementation((_id: string, from: number) =>
    ok({ records: stored.map((r) => ({ ...r, segments: at(r.segments, from) })), gags: [], staleGagVideos: [] }),
  );
  mocks.publishHighlight.mockImplementation(() => new Promise(() => {}));
  mocks.runExportJob.mockImplementation(() => new Promise(() => {}));
  mocks.getLoggedClips.mockImplementation(() => ok([]));
  mocks.defaultExportDir.mockImplementation(() => ok("/videos"));
  useToasts.setState({ toasts: [] });
  useExports.setState({ jobs: [], clippedQuestion: null });
  useHighlights.setState({ id: null, edits: {}, inFlight: [], failedJobs: [], selectedId: null, draft: null });
  stored = [record("a", seg(100, 120)), record("b", seg(20, 40), seg(60, 70)), record("c", seg(5, 15))];
  await read(0);
  view().reset(1000);
  await useHighlights.getState().load(REC);
});

describe("the highlights of a recording that is trimmed while it is open", () => {
  it("stay on their footage, also when read again", async () => {
    await trim(30);
    expect(rec("a").segments).toEqual([seg(70, 90)]);
    await useHighlights.getState().load(REC);
    expect(mocks.getHighlights).toHaveBeenLastCalledWith(REC, 30);
    expect(rec("a").segments).toEqual([seg(70, 90)]);
  });

  it("move as well when they were on their way while it was read", async () => {
    let answer: (listing: unknown) => void = () => {};
    mocks.getHighlights.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const loading = useHighlights.getState().load(REC);
    await trim(30);
    answer({ status: "ok", data: { records: stored, gags: [], staleGagVideos: [] } });
    await loading;
    expect(rec("a").segments).toEqual([seg(70, 90)]);
  });

  it("keep the selection and the trims made, with Undo", async () => {
    selectHighlight(rec("a"));
    view().setIn(105);
    view().seek(110);
    await trim(30);
    expect(view()).toMatchObject({ inS: 75, outS: 90, playheadS: 80, durationS: 970 });
    expect(savedSegments(rec("a"))).toEqual([seg(75, 90)]);
    expect(isChanged(rec("a"))).toBe(true);
    stepSegments(rec("a"), -1);
    expect(view()).toMatchObject({ inS: 70, outS: 90 });
    expect(isChanged(rec("a"))).toBe(false);
  });

  it("aren't changed by it, so a selected one is still as suggested", async () => {
    selectHighlight(rec("a"));
    await trim(30);
    expect(isChanged(rec("a"))).toBe(false);
  });

  it("keep the edits of one that isn't selected", async () => {
    selectHighlight(rec("a"));
    view().setOut(110);
    selectHighlight(rec("c"));
    await trim(3);
    expect(shownSegments(rec("a"))).toEqual([seg(97, 107)]);
  });

  it("play and save what is left of one that is partly gone", async () => {
    selectHighlight(rec("b"));
    await trim(30);
    expect(view()).toMatchObject({ inS: 0, outS: 40 });
    expect(savedSegments(rec("b"))).toEqual([seg(0, 10), seg(30, 40)]);
    await trim(50);
    expect(savedSegments(rec("b"))).toEqual([seg(10, 20)]);
    selectHighlight(rec("a"));
    selectSegment(rec("b"), 1);
    expect(view()).toMatchObject({ inS: 10, outS: 20 });
  });

  it("say so when the footage is all gone, and can't be approved then", async () => {
    selectHighlight(rec("c"));
    await trim(30);
    expect(view()).toMatchObject({ inS: null, outS: null });
    expect(rec("c").segments).toEqual([seg(-25, -15)]);
    const seeks = view().seekSeq;
    selectHighlight(rec("c"));
    expect(view()).toMatchObject({ inS: null, seekSeq: seeks });
    expect(useHighlights.getState().selectedId).toBe("c");
    expect(openApproveFor(rec("c"))).toBe(true);
    expect(useHighlights.getState().approvingId).toBeNull();
    expect(says()).toContain(TRIMMED);
  });
});

describe("a decision made before a trim", () => {
  it("is undone with the times it was made in", async () => {
    mocks.undoHighlightApprove.mockImplementation(() => ok({ ...stored[0], segments: [seg(100, 120)] }));
    selectHighlight(rec("a"));
    confirmApprove(rec("a"), "Ace", null);
    expect(mocks.publishHighlight.mock.calls[0].slice(0, 3)).toEqual([REC, 0, "a"]);
    expect(mocks.publishHighlight.mock.calls[0][3]).toMatchObject({ saved: { segments: [seg(100, 120)] } });
    await trim(30);
    expect(useHighlights.getState().inFlight[0].saved?.segments).toEqual([seg(70, 90)]);
    useToasts.getState().toasts[0].actions![0].run();
    await flush();
    expect(mocks.undoHighlightApprove).toHaveBeenCalledWith(REC, 0, "a", { segments: [seg(100, 120)], title: "a" });
    expect(view()).toMatchObject({ inS: 70, outS: 90 });
  });
});

describe("the exports of a trimmed recording", () => {
  const spec = { sessionId: REC, name: "ace", dir: null, opts: {} as never, preset: "original" as const, hasTracks: false };
  const newExport = (segments: Segment[], from: number) => ({
    gameName: "G",
    upload: null,
    defaultTitle: "t",
    label: "Original",
    export: { ...spec, offsetS: from, segments },
  });
  const clip = (inS: number, outS: number) =>
    ({ path: "/videos/ace.mp4", name: "ace", inS, outS, segments: [seg(inS, outS)], finishedAt: "2026-12-12T20:15:00+01:00" }) as ExportedClip;

  it("keep their marks and their jobs on the footage", async () => {
    mocks.getExportedClips.mockImplementation((_id: string, from: number) => ok([clip(200 - from, 210 - from)]));
    await useExportedClips.getState().load(REC);
    let end: (event: unknown) => void = () => {};
    mocks.runExportJob.mockImplementation(() => new Promise((resolve) => (end = resolve)));
    await useExports.getState().exportClip(newExport([seg(300, 310)], 0));
    expect(mocks.runExportJob.mock.calls[0][0].export).toMatchObject({ offsetS: 0, segments: [seg(300, 310)] });

    await trim(30);

    expect(useExportedClips.getState().clips[0]).toMatchObject({ inS: 170, outS: 180, segments: [seg(170, 180)] });
    expect(useExports.getState().jobs[0].export).toMatchObject({ offsetS: 30, segments: [seg(270, 280)] });
    // The job answers in the times it was asked in.
    const result = { path: "/videos/ace.mp4", actualInS: 300, actualOutS: 310, segments: [seg(300, 310)], sizeBytes: 1, encoder: "x", fellBack: false };
    end({ status: "ok", data: { kind: "done", record: null, export: result, upload: null } });
    await flush();
    expect(useExports.getState().jobs[0].status).toMatchObject({ kind: "done", result: { actualInS: 270, segments: [seg(270, 280)] } });
  });

  it("take a selection that waited in a dialog to its footage", async () => {
    const waited = newExport([seg(300, 310)], 0);
    await trim(30);
    await useExports.getState().exportClip(waited);
    expect(mocks.runExportJob.mock.calls[0][0].export).toMatchObject({ offsetS: 30, segments: [seg(270, 280)] });
  });

  it("ask for the recent ones in the times of each recording that was read", async () => {
    await trim(30);
    // As the backend does: what it isn't given an offset for is in the stored times.
    mocks.getRecentExports.mockImplementation((offsets: Record<string, number>) => {
      const entry = (recording: string) => {
        const by = offsets[recording] ?? 0;
        return { recording, exists: true, entry: clip(200 - by, 210 - by) };
      };
      return ok([entry(REC), entry("1/bg/gone")]);
    });
    await loadRecentExports();
    expect(useRecentExports.getState().recent.map((r) => r.entry.inS)).toEqual([170, 200]);
    await trim(40);
    expect(useRecentExports.getState().recent.map((r) => r.entry.inS)).toEqual([160, 200]);
  });
});

it("knows where the video of a recording starts", async () => {
  await trim(12.5);
  expect(videoStart(REC)).toBe(12.5);
  expect(videoStart("never read")).toBe(0);
});
