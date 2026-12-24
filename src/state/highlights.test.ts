import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Game, HighlightRecord } from "../bindings";
import {
  fireshareRowState,
  dropSegment,
  mergeSegments,
  needsGame,
  openApproveFor,
  showHighlights,
  savedSegments,
  selectHighlight,
  selectSegment,
  useHighlights,
} from "./highlights";
const mocks = vi.hoisted(() => ({ getHighlights: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

import { toggleRightPanel } from "./panels";
import { useToasts } from "./toasts";
import { useUi } from "./ui";
import { useView } from "./view";

const record = (over: Partial<HighlightRecord>): HighlightRecord => ({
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

describe("fireshareRowState", () => {
  const url = "https://fireshare.example/w/abc";

  it("shows nothing while Fireshare isn't connected", () => {
    expect(fireshareRowState(record({ status: "kept", fireshareUrl: url }), false)).toBeNull();
    expect(fireshareRowState(record({ status: "kept" }), false)).toBeNull();
  });

  it("opens a kept highlight that has a link", () => {
    expect(fireshareRowState(record({ status: "kept", fireshareUrl: url }), true)).toEqual({
      kind: "open",
      url,
    });
  });

  it("marks a kept highlight without a link as not on Fireshare", () => {
    expect(fireshareRowState(record({ status: "kept" }), true)).toEqual({ kind: "notOnFireshare" });
  });

  it("marks a pending or ignored record with a link as still on Fireshare", () => {
    for (const status of ["suggested", "ignored"] as const)
      expect(fireshareRowState(record({ status, fireshareUrl: url }), true)).toEqual({
        kind: "stillOnFireshare",
        url,
      });
  });

  it("shows nothing for a pending record that was never uploaded", () => {
    expect(fireshareRowState(record({ status: "suggested" }), true)).toBeNull();
  });
});

describe("needsGame", () => {
  const games = [{ id: 7, name: "Deep Rock" }] as unknown as Game[];

  it("asks when nothing is remembered", () => {
    expect(needsGame(null, games)).toBe(true);
  });

  it("asks when the remembered game is gone from the server", () => {
    expect(needsGame(99, games)).toBe(true);
  });

  it("doesn't ask when the remembered game is on the server", () => {
    expect(needsGame(7, games)).toBe(false);
  });

  it("doesn't ask again after 'no game' was picked", () => {
    expect(needsGame(0, games)).toBe(false);
  });

  it("doesn't ask when the server has no games", () => {
    expect(needsGame(null, [])).toBe(false);
  });
});

describe("approving a suggestion", () => {
  const suggestion = record({ segments: [{ startS: 10, endS: 20 }] });

  beforeEach(() => {
    useHighlights.setState({
      id: "rec",
      state: {
        kind: "ready",
        listing: { records: [suggestion], gags: [] } as never,
      },
      selectedId: suggestion.id,
      approvingId: null,
      draft: null,
      inFlight: [],
    });
    useView.setState({ durationS: 100 });
    useToasts.setState({ toasts: [] });
  });

  it("opens the picker for a selection trimmed, extended or shifted from the suggestion", () => {
    for (const [a, b] of [[11, 19], [5, 30], [18, 25], [2, 11]]) {
      useHighlights.setState({ approvingId: null });
      useView.getState().setSelection(a, b);
      expect(openApproveFor(suggestion)).toBe(true);
      expect(useHighlights.getState().approvingId).toBe(suggestion.id);
    }
  });

  it("refuses a selection outside the suggestion with a hint and keeps the selection", () => {
    useView.getState().setSelection(30, 40);
    openApproveFor(suggestion);
    expect(useHighlights.getState().approvingId).toBeNull();
    expect(useToasts.getState().toasts.map((t) => t.text)).toEqual([
      "Selection is outside this suggestion",
    ]);
    expect(useView.getState()).toMatchObject({ inS: 30, outS: 40 });
  });

  it("selects the range of the selected suggestion again when the selection is gone", () => {
    selectHighlight(suggestion);
    useView.getState().setIn(12);
    useView.getState().setOut(18);
    useView.getState().clearSelection();
    expect(openApproveFor(suggestion)).toBe(true);
    // With the trim made before the selection went.
    expect(useView.getState()).toMatchObject({ inS: 12, outS: 18 });
    expect(savedSegments(suggestion)).toEqual([{ startS: 12, endS: 18 }]);
    expect(useHighlights.getState().approvingId).toBe(suggestion.id);
  });

  it("does nothing without a selection for a record that isn't the selected one", () => {
    useHighlights.setState({ selectedId: null });
    useView.getState().clearSelection();
    expect(openApproveFor(suggestion)).toBe(false);
    expect(useView.getState().inS).toBeNull();
    expect(useHighlights.getState().approvingId).toBeNull();
  });

  it("treats a selection that only touches the suggestion's edge as outside", () => {
    useView.getState().setSelection(20, 25);
    openApproveFor(suggestion);
    expect(useHighlights.getState().approvingId).toBeNull();
  });

  it("opens the closed right column, where the picker is", () => {
    useUi.getState().set({ rightOpen: false, topTab: "highlights" });
    useView.getState().setSelection(11, 19);
    openApproveFor(suggestion);
    expect(useUi.getState()).toMatchObject({ rightOpen: true, topTab: "highlights" });
  });

  it("leaves the column closed when there is nothing to approve", () => {
    useUi.getState().set({ rightOpen: false });
    expect(openApproveFor(undefined)).toBe(false);
    expect(useUi.getState().rightOpen).toBe(false);
  });

  // The sweep's keys and C pause for the picker; out of sight it would hold them up.
  it.each([
    ["the column closes", () => toggleRightPanel("highlights")],
    ["Moments takes its place", () => toggleRightPanel("moments")],
  ])("cancels the picker when %s", (_, hide) => {
    useUi.getState().set({ rightOpen: true, topTab: "highlights" });
    useView.getState().setSelection(11, 19);
    openApproveFor(suggestion);
    expect(useHighlights.getState().approvingId).toBe(suggestion.id);
    hide();
    expect(useHighlights.getState().approvingId).toBeNull();
  });
});

describe("selecting a record with segments", () => {
  const gag = record({
    segments: [
      { startS: 100, endS: 130 },
      { startS: 150, endS: 170 },
    ],
  });

  beforeEach(() => {
    useHighlights.setState({ id: "rec", state: { kind: "ready", listing: { records: [gag], gags: [] } as never }, selectedId: null, edits: {} });
    useView.setState({ durationS: 1000, skips: [] });
  });

  it("selects its outer range, plays from its first segment and skips the gaps", () => {
    selectHighlight(gag);
    expect(useView.getState()).toMatchObject({ inS: 100, outS: 170, playheadS: 100, skips: [{ fromS: 130, toS: 150 }] });
  });

  it("jumps over the gap when playback runs into it, then plays on past the last segment", () => {
    const three = record({
      segments: [
        { startS: 100, endS: 110 },
        { startS: 120, endS: 130 },
        { startS: 140, endS: 150 },
      ],
    });
    selectHighlight(three);
    const view = () => useView.getState();
    expect(view().skipGap(105, 109.9)).toBe(false);
    expect(view().skipGap(109.9, 110.1)).toBe(true);
    expect(view()).toMatchObject({ seekTarget: 120, skips: [{ fromS: 130, toS: 140 }] });
    expect(view().skipGap(129.95, 130.2)).toBe(true);
    expect(view()).toMatchObject({ seekTarget: 140, skips: [] });
    expect(view().skipGap(149.9, 150.1)).toBe(false);
  });

  it("stops skipping once the dev seeks elsewhere", () => {
    selectHighlight(gag);
    useView.getState().seek(10);
    expect(useView.getState().skipGap(129.9, 130.1)).toBe(false);
  });

  it("doesn't skip when a seek jumps past the gap's start", () => {
    selectHighlight(gag);
    expect(useView.getState().skipGap(120, 135)).toBe(false);
  });

  it("skips no gap for a single-range suggestion", () => {
    selectHighlight(record({}));
    expect(useView.getState()).toMatchObject({ inS: 10, outS: 20, skips: [] });
  });
});

describe("trimming one segment of a suggestion", () => {
  const gag = record({
    segments: [
      { startS: 100, endS: 130 },
      { startS: 150, endS: 170 },
    ],
  });

  beforeEach(() => {
    useHighlights.setState({ id: "rec", state: { kind: "ready", listing: { records: [gag], gags: [] } as never }, selectedId: null, edits: {} });
    useView.setState({ durationS: 1000, skips: [] });
    useToasts.setState({ toasts: [] });
  });

  it("saves the segments as they are while the selection is the suggestion's outer range", () => {
    selectHighlight(gag);
    expect(savedSegments(gag)).toEqual(gag.segments);
  });

  it("makes a clicked segment the in/out selection and plays it", () => {
    selectSegment(gag, 1);
    expect(useHighlights.getState().selectedId).toBe(gag.id);
    expect(useView.getState()).toMatchObject({ inS: 150, outS: 170, seekTarget: 150, skips: [] });
  });

  it("changes only the clicked segment when in/out changes", () => {
    selectSegment(gag, 1);
    useView.getState().dragSelection(152, 165);
    expect(savedSegments(gag)).toEqual([
      { startS: 100, endS: 130 },
      { startS: 152, endS: 165 },
    ]);
  });

  it("keeps a trimmed segment when the dev clicks another one", () => {
    selectSegment(gag, 1);
    useView.getState().dragSelection(152, 165);
    selectSegment(gag, 0);
    expect(useView.getState()).toMatchObject({ inS: 100, outS: 130 });
    useView.getState().dragSelection(105, 130);
    expect(savedSegments(gag)).toEqual([
      { startS: 105, endS: 130 },
      { startS: 152, endS: 165 },
    ]);
  });

  it("moves the outer ends when in/out of the whole suggestion changes", () => {
    selectHighlight(gag);
    useView.getState().dragSelection(95, 168);
    expect(savedSegments(gag)).toEqual([
      { startS: 95, endS: 130 },
      { startS: 150, endS: 168 },
    ]);
  });

  it("joins a segment trimmed into its neighbour with it", () => {
    selectSegment(gag, 0);
    useView.getState().dragSelection(100, 155);
    expect(savedSegments(gag)).toEqual([{ startS: 100, endS: 170 }]);
  });

  it("refuses to approve with a selection outside the clicked segment", () => {
    selectSegment(gag, 1);
    for (const [a, b] of [[135, 145], [110, 120]]) {
      useView.getState().dragSelection(a, b);
      expect(savedSegments(gag)).toBeNull();
      openApproveFor(gag);
      expect(useHighlights.getState().approvingId).toBeNull();
    }
    expect(useToasts.getState().toasts.map((t) => t.text)).toEqual([
      "Selection is outside this suggestion",
      "Selection is outside this suggestion",
    ]);
  });

  it("refuses to approve the whole suggestion with a selection in a gap", () => {
    selectHighlight(gag);
    useView.getState().dragSelection(135, 145);
    openApproveFor(gag);
    expect(useHighlights.getState().approvingId).toBeNull();
  });

  it("opens the picker with the clicked segment trimmed", () => {
    selectSegment(gag, 1);
    useView.getState().dragSelection(152, 165);
    expect(openApproveFor(gag)).toBe(true);
    expect(useHighlights.getState().approvingId).toBe(gag.id);
  });
});

describe("dropping and merging segments", () => {
  const gag = record({
    segments: [
      { startS: 100, endS: 130 },
      { startS: 150, endS: 170 },
      { startS: 200, endS: 210 },
    ],
  });

  beforeEach(() => {
    useHighlights.setState({ id: "rec", state: { kind: "ready", listing: { records: [gag], gags: [] } as never }, selectedId: null, edits: {} });
    useView.setState({ durationS: 1000, skips: [] });
  });

  it("drops a segment and selects what is left as a whole", () => {
    selectHighlight(gag);
    dropSegment(gag, 1);
    expect(savedSegments(gag)).toEqual([
      { startS: 100, endS: 130 },
      { startS: 200, endS: 210 },
    ]);
    expect(useView.getState()).toMatchObject({ inS: 100, outS: 210 });
  });

  it("keeps a trimmed segment when another one is dropped", () => {
    selectSegment(gag, 0);
    useView.getState().dragSelection(105, 125);
    dropSegment(gag, 2);
    expect(savedSegments(gag)).toEqual([
      { startS: 105, endS: 125 },
      { startS: 150, endS: 170 },
    ]);
  });

  it("doesn't drop the last segment left", () => {
    const single = record({ id: "s" });
    selectHighlight(single);
    dropSegment(single, 0);
    expect(savedSegments(single)).toEqual(single.segments);
  });

  it("merges all segments into one continuous range", () => {
    selectSegment(gag, 2);
    useView.getState().dragSelection(200, 215);
    mergeSegments(gag);
    expect(savedSegments(gag)).toEqual([{ startS: 100, endS: 215 }]);
    expect(useView.getState()).toMatchObject({ inS: 100, outS: 215 });
  });

  it("stops skipping the gaps once the segments are merged", () => {
    selectHighlight(gag);
    mergeSegments(gag);
    expect(useView.getState().skips).toEqual([]);
  });
});

describe("coming back to a recording from a clip", () => {
  const picked = record({ id: "h1" });
  const inFile = (...records: HighlightRecord[]) =>
    mocks.getHighlights.mockResolvedValue({ status: "ok", data: { records, gags: [] } });
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(async () => {
    inFile(picked);
    useHighlights.setState({ id: null, edits: {} });
    useView.setState({ durationS: 100 });
    showHighlights("rec");
    await flush();
    selectHighlight(picked);
  });

  it("has the highlight selected that was, as the owner of the selection", async () => {
    showHighlights("rec");
    await flush();
    expect(useHighlights.getState().selectedId).toBe("h1");
    expect(savedSegments(picked)).toEqual(picked.segments);
  });

  it("selects nothing when the highlight is gone", async () => {
    inFile(record({ id: "h2" }));
    showHighlights("rec");
    await flush();
    expect(useHighlights.getState()).toMatchObject({ selectedId: null, draft: null });
  });

  it("selects nothing of another recording", async () => {
    showHighlights("other");
    await flush();
    expect(useHighlights.getState()).toMatchObject({ selectedId: null, draft: null });
  });
});

describe("a highlights file that can't be read", () => {
  it("is told in its sentence, with path and cause kept for Copy", async () => {
    const error = { kind: "parse", message: "The highlights file can't be read", details: "/data/highlights/rec.json: line 1" };
    mocks.getHighlights.mockResolvedValue({ status: "error", error });
    await useHighlights.getState().load("unreadable");
    expect(useHighlights.getState().state).toEqual({ kind: "error", message: error.message, details: error.details });
  });
});
