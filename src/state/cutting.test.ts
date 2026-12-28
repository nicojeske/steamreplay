import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HighlightRecord, Segment } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({
  publishHighlight: vi.fn(),
  undoHighlightApprove: vi.fn(),
  ignoreHighlight: vi.fn(),
  restoreHighlight: vi.fn(),
  getHighlights: vi.fn(),
}));
vi.mock("../bindings", async (original) => ({ ...(await original<typeof import("../bindings")>()), commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));
vi.mock("./reviewStates", () => ({ refreshReviewStates: vi.fn() }));

import { cutAtPlayhead, hintNothingToExport, playSelection, redoSegments, selectionSegments, startPass, undoSegments } from "./cutting";
import {
  confirmApprove,
  dragNewSelection,
  dropSegment,
  ignoreSelected,
  isChanged,
  mergeSegments,
  openApproveFor,
  restoreSegments,
  savedSegments,
  selectHighlight,
  selectSegment,
  shownSegments,
  stepHighlight,
  useHighlights,
} from "./highlights";
import { useToasts } from "./toasts";
import { goToMoment, useView } from "./view";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const flush = () => new Promise((r) => setTimeout(r, 0));
const seg = (startS: number, endS: number): Segment => ({ startS, endS });

const record = (id: string, segments: Segment[], over: Partial<HighlightRecord> = {}): HighlightRecord => ({
  id,
  recording: "rec",
  segments,
  kind: "funny",
  title: id,
  reason: "why",
  rank: 3,
  status: "suggested",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  ...over,
});

const joke = record("joke", [seg(100, 160)]);
const gag = record("gag", [seg(200, 230), seg(250, 270), seg(300, 310)]);
const view = () => useView.getState();
const toastTexts = () => useToasts.getState().toasts.map((t) => t.text);

/** The highlights file: what the next read returns. */
let onDisk: HighlightRecord[];
let endJob: (e: JobEnd) => void;

/** Cuts from `a` to `b` with the key. */
function cut(a: number, b: number) {
  view().setPlayhead(a);
  cutAtPlayhead();
  view().setPlayhead(b);
  cutAtPlayhead();
}

/** Drags the end of the selection that isn't at `anchor` over `to`. */
function drag(anchor: number, ...to: number[]) {
  view().grabEnd();
  for (const t of to) view().dragSelection(anchor, t);
}

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  onDisk = [joke, gag];
  mocks.getHighlights.mockImplementation(() => ok({ records: onDisk, gags: [] }));
  mocks.publishHighlight.mockImplementation(() => new Promise((resolve) => (endJob = (e) => resolve({ status: "ok", data: e }))));
  useHighlights.setState({
    id: "rec",
    state: { kind: "ready", listing: { records: onDisk, gags: [] } as never },
    selectedId: null,
    draft: null,
    edits: {},
    approvingId: null,
    inFlight: [],
  });
  view().reset(1000);
  useToasts.setState({ toasts: [] });
});

describe("cutting a suggestion", () => {
  it("marks one end first, which changes nothing yet, then takes the stretch out", () => {
    selectHighlight(joke);
    view().setPlayhead(120);
    cutAtPlayhead();
    expect(view().cutFromS).toBe(120);
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    view().setPlayhead(130);
    cutAtPlayhead();
    expect(view()).toMatchObject({ cutFromS: null, inS: 100, outS: 160 });
    expect(savedSegments(joke)).toEqual([seg(100, 120), seg(130, 160)]);
  });

  it("takes the ends in reverse order", () => {
    selectHighlight(joke);
    cut(130, 120);
    expect(savedSegments(joke)).toEqual([seg(100, 120), seg(130, 160)]);
  });

  it("cuts more than two parts out", () => {
    selectHighlight(joke);
    for (const [a, b] of [[105, 110], [120, 125], [130, 135], [150, 155]]) cut(a, b);
    expect(savedSegments(joke)).toEqual([seg(100, 105), seg(110, 120), seg(125, 130), seg(135, 150), seg(155, 160)]);
  });

  it("keeps an earlier trim", () => {
    selectHighlight(joke);
    view().setIn(110);
    view().setOut(150);
    cut(120, 130);
    expect(savedSegments(joke)).toEqual([seg(110, 120), seg(130, 150)]);
    expect(view()).toMatchObject({ inS: 110, outS: 150 });
  });

  it("keeps the trim of one segment and then has the whole record selected", () => {
    selectSegment(gag, 1);
    view().setIn(255);
    cut(210, 220);
    expect(savedSegments(gag)).toEqual([seg(200, 210), seg(220, 230), seg(255, 270), seg(300, 310)]);
    expect(view()).toMatchObject({ inS: 200, outS: 310 });
  });

  it("works on an ignored suggestion", () => {
    const ignored = { ...joke, status: "ignored" as const };
    useHighlights.setState({ state: { kind: "ready", listing: { records: [ignored], gags: [] } as never } });
    selectHighlight(ignored);
    cut(120, 130);
    expect(savedSegments(ignored)).toEqual([seg(100, 120), seg(130, 160)]);
  });

  it("refuses a cut outside or one that leaves nothing with a hint, and keeps the mark", () => {
    selectHighlight(joke);
    cut(10, 20);
    expect(view().cutFromS).toBe(10);
    view().setPlayhead(500);
    cutAtPlayhead();
    expect(toastTexts()).toEqual(["The cut doesn't touch this suggestion", "The cut would leave nothing of this suggestion"]);
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    expect(view().cutFromS).toBe(10);
  });

  it("hints when there is nothing to cut and marks nothing", () => {
    cutAtPlayhead();
    selectHighlight(joke);
    view().clearSelection();
    cutAtPlayhead();
    expect(toastTexts()).toEqual(Array(2).fill("Nothing to cut: select a suggestion or a stretch of the recording"));
    expect(view().cutFromS).toBeNull();
  });
});

describe("the hint for Ctrl+E", () => {
  const HINT = "Nothing to export: select a suggestion or a stretch of the recording";

  it("shows without a selection", () => {
    hintNothingToExport();
    expect(toastTexts()).toEqual([HINT]);
  });

  it("doesn't show with a suggestion or a free selection", () => {
    selectHighlight(joke);
    hintNothingToExport();
    view().clearSelection();
    view().setSelection(10, 20);
    hintNothingToExport();
    expect(toastTexts()).toEqual([]);
  });
});

describe("cutting a free selection", () => {
  beforeEach(() => view().setSelection(100, 200));

  it("takes the stretch out, from either end, and leaves in and out", () => {
    cut(120, 130);
    cut(160, 150);
    expect(selectionSegments()).toEqual([seg(100, 120), seg(130, 150), seg(160, 200)]);
    expect(view()).toMatchObject({ inS: 100, outS: 200, cutFromS: null });
  });

  it("moves in or out when the cut runs over it", () => {
    cut(90, 110);
    cut(180, 210);
    expect(selectionSegments()).toEqual([seg(110, 180)]);
    expect(view()).toMatchObject({ inS: 110, outS: 180 });
  });

  it("plays across the new join", () => {
    const plays = view().playSeq;
    cut(120, 130);
    expect(view()).toMatchObject({ seekTarget: 118, playSeq: plays + 1, skips: [{ fromS: 120, toS: 130 }] });
  });

  it("refuses a cut outside or one that leaves nothing with a hint", () => {
    cut(10, 20);
    view().setPlayhead(500);
    cutAtPlayhead();
    expect(toastTexts()).toEqual(["The cut doesn't touch the selection", "The cut would leave nothing of the selection"]);
    expect(selectionSegments()).toEqual([seg(100, 200)]);
  });

  it("leaves a selected suggestion alone that doesn't own the selection", () => {
    selectHighlight(joke);
    view().setSelection(400, 500);
    cut(420, 430);
    expect(selectionSegments()).toEqual([seg(400, 420), seg(430, 500)]);
    expect(shownSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("changes only what is exported of a kept highlight", () => {
    const kept = { ...gag, status: "kept" as const };
    const before = structuredClone(kept);
    useHighlights.setState({ state: { kind: "ready", listing: { records: [kept], gags: [] } as never } });
    selectHighlight(kept);
    cut(210, 220);
    expect(selectionSegments()).toEqual([seg(200, 210), seg(220, 230), seg(250, 270), seg(300, 310)]);
    expect(kept).toEqual(before);
    expect(useHighlights.getState().edits).toEqual({});
    expect(shownSegments(kept)).toEqual(gag.segments);
    for (const command of Object.values(mocks)) expect(command).not.toHaveBeenCalled();
    selectHighlight(kept);
    expect(selectionSegments()).toEqual(gag.segments);
  });

  describe("undo and redo", () => {
    it("go back and forth over the cuts, in and out included", () => {
      cut(120, 130);
      view().setOut(180);
      cut(90, 110);
      expect(selectionSegments()).toEqual([seg(110, 120), seg(130, 180)]);
      undoSegments();
      expect(selectionSegments()).toEqual([seg(100, 120), seg(130, 180)]);
      undoSegments();
      expect(selectionSegments()).toEqual([seg(100, 200)]);
      expect(undoSegments()).toBe(false);
      redoSegments();
      redoSegments();
      expect(selectionSegments()).toEqual([seg(110, 120), seg(130, 180)]);
      expect(redoSegments()).toBe(false);
    });

    it("do nothing for in/out changes alone, dragged ones too, and nothing once a whole new selection is made", () => {
      view().setIn(110);
      drag(110, 190);
      expect(undoSegments()).toBe(false);
      expect(selectionSegments()).toEqual([seg(110, 190)]);
      cut(120, 130);
      view().setSelection(300, 400);
      expect(undoSegments()).toBe(false);
      expect(selectionSegments()).toEqual([seg(300, 400)]);
    });

    it("cancel a half-made cut", () => {
      cut(120, 130);
      view().setPlayhead(150);
      cutAtPlayhead();
      undoSegments();
      expect(view().cutFromS).toBeNull();
    });
  });
});

describe("the selection minus its cuts", () => {
  beforeEach(() => {
    view().setSelection(100, 200);
    cut(120, 130);
    cut(160, 170);
  });

  it("keeps the cuts when an end moves before them", () => {
    view().setIn(110);
    view().setOut(190);
    expect(selectionSegments()).toEqual([seg(110, 120), seg(130, 160), seg(170, 190)]);
  });

  it("shortens a cut that an end runs into", () => {
    view().setIn(125);
    view().dragSelection(125, 165);
    expect(selectionSegments()).toEqual([seg(130, 160)]);
  });

  it("drops a cut that an end moves past", () => {
    view().setIn(135);
    view().setOut(155);
    expect(selectionSegments()).toEqual([seg(135, 155)]);
  });

  it("keeps the cuts when an end moves outward", () => {
    view().setIn(90);
    view().dragSelection(90, 210);
    expect(selectionSegments()).toEqual([seg(90, 120), seg(130, 160), seg(170, 210)]);
  });

  it("has a cut again that an end moved over and back", () => {
    view().setIn(140);
    cut(145, 150);
    view().setIn(100);
    expect(selectionSegments()).toEqual([seg(100, 120), seg(130, 145), seg(150, 160), seg(170, 200)]);
  });

  it("is the whole selection when both ends are inside one cut", () => {
    view().setIn(122);
    view().setOut(128);
    expect(selectionSegments()).toEqual([seg(122, 128)]);
  });

  it("has no cuts after a whole new selection", () => {
    view().setSelection(90, 210);
    expect(selectionSegments()).toEqual([seg(90, 210)]);
    cut(120, 130);
    view().clearSelection();
    expect(selectionSegments()).toBeNull();
    view().setIn(90);
    view().setOut(210);
    expect(selectionSegments()).toEqual([seg(90, 210)]);
    cut(120, 130);
    selectHighlight(joke);
    expect(selectionSegments()).toEqual([seg(100, 160)]);
  });
});

/** Shift+drags from `a` to `b` on the timeline. */
function shiftDrag(a: number, b: number) {
  view().setSelection(a, a);
  dragNewSelection(a, b);
}

describe("who the selection belongs to", () => {
  const twice = record("twice", [seg(10, 40)]);
  beforeEach(() => {
    onDisk = [joke, gag, twice];
    useHighlights.setState({ state: { kind: "ready", listing: { records: onDisk, gags: [] } as never } });
  });

  it("is free after a Shift+drag over a suggestion with more than one segment: no gaps, suggestion unchanged", () => {
    selectHighlight(twice);
    cut(20, 30);
    shiftDrag(5, 45);
    expect(selectionSegments()).toEqual([seg(5, 45)]);
    stepHighlight(1);
    expect(shownSegments(twice)).toEqual([seg(10, 20), seg(30, 40)]);
  });

  it("is the suggestion's after a Shift+drag over its single segment, which retimes it", () => {
    selectHighlight(joke);
    shiftDrag(90, 150);
    expect(selectionSegments()).toEqual([seg(90, 150)]);
    expect(savedSegments(joke)).toEqual([seg(90, 150)]);
    stepHighlight(1);
    expect(shownSegments(joke)).toEqual([seg(90, 150)]);
  });

  it("stays free when an end of a new selection is moved onto the suggestion", () => {
    selectHighlight(joke);
    shiftDrag(0, 60);
    cut(20, 30);
    view().setOut(110);
    expect(selectionSegments()).toEqual([seg(0, 20), seg(30, 110)]);
    expect(shownSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("is free after clearing, also with in and out set again over the suggestion", () => {
    selectHighlight(joke);
    view().clearSelection();
    view().setIn(90);
    view().setOut(150);
    cut(120, 130);
    expect(selectionSegments()).toEqual([seg(90, 120), seg(130, 150)]);
    expect(shownSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("refuses to approve from a free selection, with the hint", () => {
    selectHighlight(joke);
    view().setSelection(110, 120);
    expect(savedSegments(joke)).toBeNull();
    openApproveFor(joke);
    expect(useHighlights.getState().approvingId).toBeNull();
    expect(toastTexts()).toEqual(["Selection is outside this suggestion"]);
  });

  it("refuses to approve while in and out are the same time, which Undo takes back", () => {
    selectHighlight(joke);
    view().setOut(120);
    view().setIn(120);
    openApproveFor(joke);
    expect(useHighlights.getState().approvingId).toBeNull();
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 120)]);
  });

  it("keeps a trim through Esc", () => {
    selectHighlight(joke);
    view().setIn(110);
    view().clearSelection();
    stepHighlight(1);
    stepHighlight(-1);
    expect(savedSegments(joke)).toEqual([seg(110, 160)]);
  });

  it("keeps a trim and a cut when going to a moment clears the selection", () => {
    selectHighlight(joke);
    view().setIn(110);
    cut(120, 130);
    goToMoment(0, 500);
    expect(selectionSegments()).toBeNull();
    selectHighlight(joke);
    expect(selectionSegments()).toEqual([seg(110, 120), seg(130, 160)]);
  });

  it("clears the suggestion's selection on the way back to the moment selected before", () => {
    goToMoment(0, 500);
    selectHighlight(joke);
    goToMoment(0, 500);
    expect(view().inS).toBeNull();
  });

  it("starts a free selection with an in point past the suggestion's out point", () => {
    selectHighlight(joke);
    view().setOut(120);
    view().setIn(130);
    expect(selectionSegments()).toEqual([seg(130, 1000)]);
    expect(shownSegments(joke)).toEqual([seg(100, 120)]);
  });

  it("leaves the suggestion's steps alone with Undo and Redo while the selection is free", () => {
    selectHighlight(joke);
    cut(120, 130);
    view().setSelection(300, 400);
    expect(undoSegments()).toBe(false);
    view().clearSelection();
    expect(undoSegments()).toBe(false);
    expect(view().inS).toBeNull();
    selectHighlight(joke);
    undoSegments();
    view().clearSelection();
    expect(redoSegments()).toBe(false);
    expect(shownSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("forgets the edits of an ignored suggestion without taking over a free selection", async () => {
    mocks.ignoreHighlight.mockImplementation(() => {
      onDisk = [{ ...joke, status: "ignored" }];
      useHighlights.setState({ state: { kind: "ready", listing: { records: onDisk, gags: [] } as never } });
      view().setSelection(110, 120);
      return ok(onDisk[0]);
    });
    selectHighlight(joke);
    ignoreSelected();
    await flush();
    expect(view()).toMatchObject({ inS: 110, outS: 120 });
    expect(savedSegments(onDisk[0])).toBeNull();
  });
});

describe("what a selected record exports", () => {
  it("is a suggestion's segments as shown: trimmed and cut", () => {
    selectHighlight(gag);
    expect(selectionSegments()).toEqual(gag.segments);
    view().setIn(205);
    cut(255, 260);
    expect(selectionSegments()).toEqual([seg(205, 230), seg(250, 255), seg(260, 270), seg(300, 310)]);
  });

  it("is a kept highlight's segments, trimmed by in and out", () => {
    const kept = { ...gag, status: "kept" as const };
    useHighlights.setState({ state: { kind: "ready", listing: { records: [kept], gags: [] } as never } });
    selectHighlight(kept);
    expect(selectionSegments()).toEqual(gag.segments);
    view().setIn(210);
    expect(selectionSegments()).toEqual([seg(210, 230), seg(250, 270), seg(300, 310)]);
  });

  it("is what is left of a suggestion when an end moves past its first segment", () => {
    selectHighlight(gag);
    view().setIn(260);
    expect(selectionSegments()).toEqual([seg(260, 270), seg(300, 310)]);
  });

  it("is one segment while that segment is the selection", () => {
    selectHighlight(gag);
    selectSegment(gag, 1);
    expect(selectionSegments()).toEqual([seg(250, 270)]);
  });
});

describe("a half-made cut", () => {
  beforeEach(() => {
    selectHighlight(joke);
    view().setPlayhead(120);
    cutAtPlayhead();
  });

  it("survives trimming", () => {
    view().setIn(105);
    view().dragSelection(105, 155);
    expect(view().cutFromS).toBe(120);
  });

  it("is cancelled by selecting something else", () => {
    selectHighlight(gag);
    expect(view().cutFromS).toBeNull();
    cutAtPlayhead();
    view().setSelection(1, 2);
    expect(view().cutFromS).toBeNull();
  });

  it("is cancelled by opening another recording", () => {
    view().reset(500);
    expect(view().cutFromS).toBeNull();
  });
});

describe("playback", () => {
  it("starts 2 s before the new join and skips every gap", () => {
    selectHighlight(gag);
    const plays = view().playSeq;
    cut(210, 220);
    expect(view()).toMatchObject({
      seekTarget: 208,
      playSeq: plays + 1,
      skips: [
        { fromS: 210, toS: 220 },
        { fromS: 230, toS: 250 },
        { fromS: 270, toS: 300 },
      ],
    });
  });

  it("“Play the selection” skips the gaps on every pass, also after a seek", () => {
    selectHighlight(joke);
    cut(120, 130);
    view().seek(125);
    expect(view().skips).toEqual([]);
    playSelection();
    expect(view()).toMatchObject({ loop: true, seekTarget: 100, skips: [{ fromS: 120, toS: 130 }] });
    view().skipGap(119.9, 120.1);
    startPass();
    expect(view()).toMatchObject({ seekTarget: 100, skips: [{ fromS: 120, toS: 130 }] });
  });

  it("goes on inside what is left after a drop", () => {
    selectHighlight(gag);
    view().setPlayhead(255);
    dropSegment(gag, 1);
    expect(view()).toMatchObject({ seekTarget: 300, playheadS: 300, skips: [{ fromS: 230, toS: 300 }] });
    view().setPlayhead(305);
    dropSegment(gag, 1);
    expect(view()).toMatchObject({ seekTarget: 200, skips: [] });
  });

  it("stays where it is after a drop of another segment", () => {
    selectHighlight(gag);
    view().setPlayhead(205);
    const seeks = view().seekSeq;
    dropSegment(gag, 1);
    expect(view()).toMatchObject({ playheadS: 205, seekSeq: seeks, skips: [{ fromS: 230, toS: 300 }] });
  });
});

describe("playing a free selection with cuts", () => {
  it("starts at the first segment left and skips the cuts on every pass", () => {
    view().setSelection(100, 200);
    cut(120, 130);
    view().setIn(125);
    playSelection();
    expect(view()).toMatchObject({ loop: true, seekTarget: 130, skips: [] });
    view().setIn(110);
    startPass();
    expect(view()).toMatchObject({ seekTarget: 110, skips: [{ fromS: 120, toS: 130 }] });
  });
});

describe("undo and redo", () => {
  it("go through trims, a cut, a drop and a merge in the order they were made", () => {
    selectHighlight(gag);
    view().setIn(205);
    cut(215, 220);
    dropSegment(gag, 3);
    view().setOut(265);
    mergeSegments(gag);
    const states = [
      gag.segments,
      [seg(205, 230), seg(250, 270), seg(300, 310)],
      [seg(205, 215), seg(220, 230), seg(250, 270), seg(300, 310)],
      [seg(205, 215), seg(220, 230), seg(250, 270)],
      [seg(205, 215), seg(220, 230), seg(250, 265)],
      [seg(205, 265)],
    ];
    expect(savedSegments(gag)).toEqual(states[5]);
    for (const state of states.slice(0, -1).reverse()) {
      undoSegments();
      expect(savedSegments(gag)).toEqual(state);
    }
    expect(undoSegments()).toBe(false);
    for (const state of states.slice(1)) {
      redoSegments();
      expect(savedSegments(gag)).toEqual(state);
    }
    expect(redoSegments()).toBe(false);
  });

  it("take back each in or out point on its own", () => {
    selectHighlight(joke);
    view().setIn(110);
    view().setOut(150);
    undoSegments();
    expect(view()).toMatchObject({ inS: 110, outS: 160 });
    undoSegments();
    expect(view()).toMatchObject({ inS: 100, outS: 160 });
    expect(undoSegments()).toBe(false);
    redoSegments();
    redoSegments();
    expect(savedSegments(joke)).toEqual([seg(110, 150)]);
    expect(redoSegments()).toBe(false);
  });

  it("take back a drag of an end as one step, however far it went", () => {
    selectHighlight(joke);
    drag(160, 110, 130, 90);
    drag(90, 150, 140);
    expect(savedSegments(joke)).toEqual([seg(90, 140)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(90, 160)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    expect(undoSegments()).toBe(false);
    redoSegments();
    expect(savedSegments(joke)).toEqual([seg(90, 160)]);
  });

  it("have no step for an end that is where it was, nor for one dragged there and back", () => {
    selectHighlight(joke);
    view().setIn(110);
    undoSegments();
    view().setOut(160);
    drag(160, 120, 100);
    expect(undoSegments()).toBe(false);
    redoSegments();
    expect(savedSegments(joke)).toEqual([seg(110, 160)]);
  });

  it("take back a Shift+drag over a suggestion of one segment as one step", () => {
    selectHighlight(joke);
    view().setSelection(90, 90);
    for (const t of [95, 120, 150]) dragNewSelection(90, t);
    expect(savedSegments(joke)).toEqual([seg(90, 150)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    expect(undoSegments()).toBe(false);
  });

  it("take back the trim of one segment, which stays the selection, and leave the others alone", () => {
    selectSegment(gag, 0);
    view().setIn(205);
    selectSegment(gag, 1);
    view().setIn(255);
    drag(255, 265);
    expect(savedSegments(gag)).toEqual([seg(205, 230), seg(255, 265), seg(300, 310)]);
    undoSegments();
    undoSegments();
    expect(savedSegments(gag)).toEqual([seg(205, 230), seg(250, 270), seg(300, 310)]);
    expect(view()).toMatchObject({ inS: 250, outS: 270 });
    redoSegments();
    expect(savedSegments(gag)).toEqual([seg(205, 230), seg(255, 270), seg(300, 310)]);
  });

  it("have the whole suggestion selected when a trim that joined two segments is taken back", () => {
    selectSegment(gag, 1);
    drag(250, 305);
    expect(savedSegments(gag)).toEqual([seg(200, 230), seg(250, 310)]);
    undoSegments();
    expect(savedSegments(gag)).toEqual(gag.segments);
    expect(view()).toMatchObject({ inS: 200, outS: 310 });
  });

  it("bring the last valid range back first when an end was dragged out of the suggestion", () => {
    selectHighlight(joke);
    view().setIn(110);
    drag(160, 140, 165, 200);
    expect(savedSegments(joke)).toBeNull();
    expect(shownSegments(joke)).toEqual([seg(110, 160)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(110, 160)]);
    expect(view()).toMatchObject({ inS: 110, outS: 160 });
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("bring it back after an in point past the suggestion's end or an out point before its start", () => {
    selectHighlight(joke);
    view().setOut(150);
    view().setIn(170);
    view().setOut(300);
    expect(savedSegments(joke)).toBeNull();
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 150)]);
    view().setOut(90);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 150)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("take back a cut made outside the suggestion before they bring its range back", () => {
    selectHighlight(joke);
    view().setIn(170);
    cut(180, 190);
    undoSegments();
    expect(selectionSegments()).toEqual([seg(170, 1000)]);
    undoSegments();
    expect(selectionSegments()).toEqual([seg(100, 160)]);
  });

  it("change nothing while the approve picker is open", () => {
    selectHighlight(joke);
    view().setIn(110);
    openApproveFor(joke);
    expect(undoSegments()).toBe(false);
    expect(savedSegments(joke)).toEqual([seg(110, 160)]);
  });

  it("have no steps for the ends of a kept highlight", () => {
    const kept = { ...joke, status: "kept" as const };
    useHighlights.setState({ state: { kind: "ready", listing: { records: [kept], gags: [] } as never } });
    selectHighlight(kept);
    view().setIn(110);
    drag(110, 150);
    expect(undoSegments()).toBe(false);
    expect(view()).toMatchObject({ inS: 110, outS: 150 });
    expect(useHighlights.getState().edits).toEqual({});
  });

  it("forget what was undone once something else is cut", () => {
    selectHighlight(joke);
    cut(120, 130);
    undoSegments();
    cut(140, 150);
    expect(redoSegments()).toBe(false);
    expect(savedSegments(joke)).toEqual([seg(100, 140), seg(150, 160)]);
  });
});

describe("a changed suggestion", () => {
  it("is one whose segments differ from the stored ones, until they are the same again", () => {
    selectHighlight(joke);
    expect(isChanged(joke)).toBe(false);
    view().setIn(110);
    expect(isChanged(joke)).toBe(true);
    undoSegments();
    expect(isChanged(joke)).toBe(false);
    redoSegments();
    expect(isChanged(joke)).toBe(true);
    drag(160, 100);
    expect(isChanged(joke)).toBe(false);
    cut(120, 130);
    expect(isChanged(joke)).toBe(true);
  });

  it("stays marked while another one is selected", () => {
    selectHighlight(joke);
    view().setIn(110);
    selectHighlight(gag);
    expect([isChanged(joke), isChanged(gag)]).toEqual([true, false]);
  });

  it("is not one that only ends after the recording does", () => {
    view().reset(155);
    selectHighlight(joke);
    expect(view().outS).toBe(155);
    expect(isChanged(joke)).toBe(false);
    view().setIn(110);
    view().setDuration(154);
    undoSegments();
    expect(isChanged(joke)).toBe(false);
  });

  it("gets its stored segments back in one step, which can be undone", () => {
    selectHighlight(gag);
    view().setIn(205);
    dropSegment(gag, 1);
    mergeSegments(gag);
    restoreSegments(gag);
    expect(savedSegments(gag)).toEqual(gag.segments);
    expect(view()).toMatchObject({ inS: 200, outS: 310 });
    expect(isChanged(gag)).toBe(false);
    undoSegments();
    expect(savedSegments(gag)).toEqual([seg(205, 310)]);
    redoSegments();
    expect(savedSegments(gag)).toEqual(gag.segments);
  });
});

describe("kept edits", () => {
  it("a trim, a cut and their undo steps survive N then P", () => {
    selectHighlight(joke);
    cut(120, 130);
    view().setOut(150);
    stepHighlight(1);
    expect(useHighlights.getState().selectedId).toBe("gag");
    expect(shownSegments(joke)).toEqual([seg(100, 120), seg(130, 150)]);
    stepHighlight(-1);
    expect(savedSegments(joke)).toEqual([seg(100, 120), seg(130, 150)]);
    expect(view()).toMatchObject({ inS: 100, outS: 150, skips: [{ fromS: 120, toS: 130 }] });
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 120), seg(130, 160)]);
    undoSegments();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
  });

  it("survive a moment being selected in between", () => {
    selectHighlight(joke);
    view().setIn(110);
    view().setSelection(400, 410);
    expect(shownSegments(joke)).toEqual([seg(110, 160)]);
    selectHighlight(joke);
    expect(view()).toMatchObject({ inS: 110, outS: 160 });
  });

  it("survive reading the file again and opening another recording", async () => {
    selectHighlight(joke);
    cut(120, 130);
    view().setOut(150);
    await useHighlights.getState().load("rec");
    expect(savedSegments(joke)).toEqual([seg(100, 120), seg(130, 150)]);
    view().reset(1000);
    await useHighlights.getState().load("other");
    expect(shownSegments(joke)).toEqual(joke.segments);
    await useHighlights.getState().load("rec");
    expect(shownSegments(joke)).toEqual([seg(100, 120), seg(130, 150)]);
  });

  it("are gone after an ignore, also after its Undo", async () => {
    selectHighlight(joke);
    cut(120, 130);
    view().setOut(150);
    mocks.ignoreHighlight.mockImplementation(() => {
      onDisk = [{ ...joke, status: "ignored" }, gag];
      return ok(onDisk[0]);
    });
    mocks.restoreHighlight.mockImplementation(() => {
      onDisk = [joke, gag];
      return ok(joke);
    });
    ignoreSelected();
    await flush();
    expect(useHighlights.getState().selectedId).toBe("gag");
    expect(shownSegments(joke)).toEqual([seg(100, 160)]);
    useToasts.getState().toasts[0].actions?.[0].run();
    await flush();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    expect(undoSegments()).toBe(false);
  });

  it("are gone after ignoring the last pending suggestion, which stays selected", async () => {
    onDisk = [joke];
    useHighlights.setState({ state: { kind: "ready", listing: { records: onDisk, gags: [] } as never } });
    selectHighlight(joke);
    cut(120, 130);
    view().setOut(150);
    mocks.ignoreHighlight.mockImplementation(() => {
      onDisk = [{ ...joke, status: "ignored" }];
      return ok(onDisk[0]);
    });
    ignoreSelected();
    await flush();
    expect(savedSegments(onDisk[0])).toEqual([seg(100, 160)]);
    expect(view()).toMatchObject({ inS: 100, outS: 160 });
  });
});

describe("approving a cut suggestion", () => {
  const cutUp = [seg(100, 110), seg(115, 120), seg(130, 140), seg(145, 160)];
  beforeEach(() => {
    selectHighlight(joke);
    cut(110, 115);
    cut(120, 130);
    cut(140, 145);
    confirmApprove(joke, "Joke", null);
  });

  it("saves the cut segments, and the edits are gone", async () => {
    expect(mocks.publishHighlight.mock.calls[0][3]).toMatchObject({ saved: { segments: cutUp } });
    const kept = { ...joke, segments: cutUp, status: "kept" as const };
    onDisk = [kept, gag];
    endJob({ kind: "done", record: kept, export: null, upload: null });
    await flush();
    expect(useHighlights.getState().edits).toEqual({});
    selectHighlight(kept);
    expect(undoSegments()).toBe(false);
  });

  it("puts the earlier segments back on Undo", async () => {
    mocks.undoHighlightApprove.mockReturnValue(ok(null));
    useToasts.getState().toasts[0].actions?.[0].run();
    expect(mocks.undoHighlightApprove).toHaveBeenCalledWith("rec", 0, "joke", { segments: [seg(100, 160)], title: "joke" });
    await flush();
    expect(savedSegments(joke)).toEqual([seg(100, 160)]);
    expect(undoSegments()).toBe(false);
  });

  it("keeps the edits when the clip could not be saved", async () => {
    endJob({ kind: "failed", phase: "export", error: { kind: "ffmpeg", message: "no encoder" }, path: null });
    await flush();
    selectHighlight(joke);
    expect(savedSegments(joke)).toEqual(cutUp);
  });

  it("can't be cut while its clip is being saved", () => {
    selectHighlight(joke);
    view().setPlayhead(105);
    cutAtPlayhead();
    expect(view().cutFromS).toBeNull();
    expect(undoSegments()).toBe(false);
    expect(toastTexts()).toContain("Its clip is already being saved");
  });
});
