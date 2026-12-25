import { describe, expect, it } from "vitest";
import {
  clampView,
  fitView,
  followView,
  gestureFor,
  itemInTime,
  limitsFor,
  menuEntries,
  menuTargetFor,
  segmentBoxes,
  MAX_PX_PER_SECOND,
  panBy,
  placeWordLabels,
  pxToTime,
  revealView,
  rowAtY,
  speakerRows,
  ticksBetween,
  tickStep,
  timeToPx,
  tracksHeightFit,
  turnsShowText,
  wheelIntent,
  wordFits,
  wordBlockText,
  addRowHeights,
  ADD_H,
  ROW_H,
  WAVE_H,
  wordLabelTop,
  WORD_H,
  WORD_TOP,
  WORD_LABEL_H,
  wordsInRect,
  zoneAt,
  zoomAround,
  type ViewLimits,
} from "./laneGeometry";

// Cases marked "Fireshare" are ported from Fireshare's laneView.test.js (e0b3d6d9), where a view is
// {start, pxPerSecond}; here it is {start, end}. A 100 s Clip, at least 2 s on screen.
const L: ViewLimits = { duration: 100, minSpan: 2 };

describe("clampView", () => {
  it("keeps a view inside the limits", () => {
    expect(clampView({ start: 20, end: 40 }, L)).toEqual({ start: 20, end: 40 });
  });
  it("keeps at least the smallest span, growing to the right", () => {
    expect(clampView({ start: 30, end: 30.5 }, L)).toEqual({ start: 30, end: 32 });
  });
  it("stops at either end, keeping the span", () => {
    expect(clampView({ start: -5, end: 15 }, L)).toEqual({ start: 0, end: 20 });
    expect(clampView({ start: 90, end: 110 }, L)).toEqual({ start: 80, end: 100 });
  });
  it("never shows more than the whole timeline", () => {
    expect(clampView({ start: -50, end: 300 }, L)).toEqual({ start: 0, end: 100 });
  });
});

describe("fitView", () => {
  it("shows the whole timeline (Fireshare)", () => {
    expect(fitView(L)).toEqual({ start: 0, end: 100 });
  });
});

describe("zoomAround", () => {
  const view = { start: 20, end: 40 };
  it("keeps the anchor time at the same place when zooming in (Fireshare)", () => {
    expect(zoomAround(view, 0.5, 30, L)).toEqual({ start: 25, end: 35 });
    expect(zoomAround(view, 0.5, 25, L)).toEqual({ start: 22.5, end: 32.5 });
  });
  it("zooms out around the anchor too (Fireshare)", () => {
    expect(zoomAround(view, 2, 30, L)).toEqual({ start: 10, end: 50 });
  });
  it("never zooms out past the whole timeline (Fireshare)", () => {
    expect(zoomAround({ start: 20, end: 90 }, 10, 30, L)).toEqual({ start: 0, end: 100 });
  });
  it("never zooms in past the smallest span (Fireshare)", () => {
    const next = zoomAround({ start: 0, end: 4 }, 0.01, 1, L);
    expect(next.end - next.start).toBe(2);
  });
  it("stays inside the timeline when the anchor is near an edge (Fireshare)", () => {
    const next = zoomAround({ start: 90, end: 100 }, 2, 99, L);
    expect(next.end).toBeLessThanOrEqual(100);
    expect(next.start).toBeGreaterThanOrEqual(0);
    expect(next.end - next.start).toBe(20);
  });
});

describe("panBy", () => {
  const view = { start: 20, end: 40 };
  it("moves the view by seconds (Fireshare)", () => {
    expect(panBy(view, 5, L)).toEqual({ start: 25, end: 45 });
    expect(panBy(view, -5, L)).toEqual({ start: 15, end: 35 });
  });
  it("stops at the start (Fireshare)", () => {
    expect(panBy(view, -50, L)).toEqual({ start: 0, end: 20 });
  });
  it("stops when the view reaches the end (Fireshare)", () => {
    expect(panBy(view, 500, L)).toEqual({ start: 80, end: 100 });
  });
  it("cannot pan a fitted view (Fireshare)", () => {
    expect(panBy(fitView(L), 5, L)).toEqual(fitView(L));
  });
});

describe("followView", () => {
  const view = { start: 20, end: 40 };
  it("stays put, the same object, while the playhead is in the first 90 % (Fireshare)", () => {
    expect(followView(view, 20, L)).toBe(view);
    expect(followView(view, 37.9, L)).toBe(view);
  });
  it("pages once the playhead passes 90 %, landing it at 10 % (Fireshare: page flip)", () => {
    expect(followView(view, 38.5, L)).toEqual({ start: 36.5, end: 56.5 });
  });
  it("jumps to a playhead before the left edge (Fireshare)", () => {
    expect(followView(view, 5, L)).toEqual({ start: 3, end: 23 });
  });
  it("jumps to a playhead far past the right edge (Fireshare)", () => {
    expect(followView(view, 90, L)).toEqual({ start: 80, end: 100 });
  });
  it("does not page past the end (Fireshare)", () => {
    expect(followView({ start: 70, end: 90 }, 99, L)).toEqual({ start: 80, end: 100 });
  });
});

describe("revealView", () => {
  const view = { start: 20, end: 40 };
  it("leaves a visible time alone, the same object (Fireshare)", () => {
    expect(revealView(view, 30, L)).toBe(view);
  });
  it("centres an earlier or a later time, keeping the zoom", () => {
    expect(revealView(view, 12, L)).toEqual({ start: 2, end: 22 });
    expect(revealView(view, 70, L)).toEqual({ start: 60, end: 80 });
  });
  it("stays inside the timeline", () => {
    expect(revealView(view, 3, L)).toEqual({ start: 0, end: 20 });
  });
});

describe("time and pixels", () => {
  // 20 s on a 1000 px track: 50 px per second.
  const view = { start: 20, end: 40 };
  it("maps time to a track pixel (Fireshare)", () => {
    expect(timeToPx(view, 1000, 20)).toBe(0);
    expect(timeToPx(view, 1000, 22.5)).toBe(125);
    expect(timeToPx(view, 1000, 10)).toBe(-500);
  });
  it("maps a track pixel back to time (Fireshare)", () => {
    expect(pxToTime(view, 1000, 125)).toBe(22.5);
    expect(pxToTime(view, 1000, 0)).toBe(20);
  });
  it("round-trips (Fireshare)", () => {
    expect(pxToTime(view, 1000, timeToPx(view, 1000, 37.3))).toBeCloseTo(37.3, 9);
  });
});

describe("limitsFor", () => {
  it("lets a Clip lane zoom in to MAX_PX_PER_SECOND (Fireshare)", () => {
    expect(MAX_PX_PER_SECOND).toBe(1200);
    expect(limitsFor(100, 1500)).toEqual({ duration: 100, minSpan: 1.25 });
  });
  it("still has a smallest span before the track is measured", () => {
    expect(limitsFor(100, 0).minSpan).toBeGreaterThan(0);
  });
});

describe("tickStep", () => {
  it("picks the smallest step that keeps ticks at least 80 px apart (Fireshare)", () => {
    expect(tickStep(300)).toBe(0.5); // 150 px; 0.2 s would be 60 px
    expect(tickStep(100)).toBe(1);
    expect(tickStep(50)).toBe(2);
    expect(tickStep(10)).toBe(10);
    expect(tickStep(1)).toBe(120);
    expect(tickStep(0.28)).toBe(300);
  });
  it("takes another gap (the recording timeline keeps 90 px)", () => {
    expect(tickStep(10, 90)).toBe(10);
    expect(tickStep(8.5, 90)).toBe(15);
  });
  it("falls back to the largest step when zoomed far out (Fireshare)", () => {
    expect(tickStep(0.0001)).toBe(3600);
  });
});

describe("ticksBetween", () => {
  it("lists multiples of the step inside the range, clipped to 0..duration (Fireshare)", () => {
    expect(ticksBetween(3, 11, 5, 100)).toEqual([5, 10]);
    expect(ticksBetween(-20, 4, 2, 100)).toEqual([0, 2, 4]);
    expect(ticksBetween(95, 140, 5, 100)).toEqual([95, 100]);
  });
  it("has no float drift on fractional steps (Fireshare)", () => {
    expect(ticksBetween(0, 1, 0.2, 100)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });
});

describe("speakerRows", () => {
  it("stacks one 58 px row per Speaker, then the row that adds one", () => {
    const rows = speakerRows(3);
    expect([0, 1, 2].map(rows.rowTop)).toEqual([0, 58, 116]);
    expect(rows.rowsEnd).toBe(174);
    expect(rows.height).toBe(174 + 26);
  });
});

describe("rowAtY", () => {
  const rows = speakerRows(2);
  it("gives the Speaker row under y (Fireshare)", () => {
    expect([0, 57, 58, rows.rowsEnd - 1].map((y) => rowAtY(rows, y))).toEqual([0, 0, 1, 1]);
  });
  it("gives the first row above the rows (Fireshare)", () => {
    expect(rowAtY(rows, -15)).toBe(0);
  });
  it("gives a new Speaker (rowCount) on Add Speaker and anywhere below it", () => {
    expect(rowAtY(rows, rows.rowsEnd)).toBe(2);
    expect(rowAtY(rows, rows.height + 50)).toBe(2);
  });
});

describe("tracksHeightFit", () => {
  const all = { speakers: 2, audio: true };
  it("grows by a row per Speaker", () => {
    expect(tracksHeightFit({ ...all, speakers: 3 }, 2000) - tracksHeightFit(all, 2000)).toBe(58);
  });
  it("leaves out Audio without a file, and every row and Add Speaker without a transcript", () => {
    // Without Audio, the room that Add Speaker grows into stays (`addRowHeights`).
    expect(tracksHeightFit(all, 2000) - tracksHeightFit({ ...all, audio: false }, 2000)).toBe(40 - 32);
    expect(tracksHeightFit({ speakers: null, audio: true }, 2000) - tracksHeightFit({ speakers: null, audio: false }, 2000)).toBe(40);
    expect(tracksHeightFit(all, 2000) - tracksHeightFit({ ...all, speakers: null }, 2000)).toBe(2 * 58 + 26);
  });
  it("is capped at 60 % of the editor (Fireshare)", () => {
    expect(tracksHeightFit({ speakers: 14, audio: true }, 800)).toBe(480);
  });
});

describe("turnsShowText", () => {
  it("shows turns as text below 75 px per second, where a word has no room for its own", () => {
    expect(turnsShowText(74.9)).toBe(true);
    expect(turnsShowText(75)).toBe(false);
  });
});

/** 10 px a letter. */
const measure = (text: string) => text.length * 10;

describe("wordFits", () => {
  it("takes the whole text with 3 px on each side", () => {
    expect(wordFits("chicken", 76, measure)).toBe(true);
    expect(wordFits("chicken", 75.9, measure)).toBe(false);
    expect(wordFits("a", 16, measure)).toBe(true);
  });
});

describe("addRowHeights", () => {
  it("is the button's row, and the Audio track at its height", () => {
    expect(addRowHeights(false, true)).toEqual({ add: ADD_H, wave: WAVE_H, spare: 0 });
  });
  it("is as high as a Speaker's row while words are over it, so that their labels have room", () => {
    const { add } = addRowHeights(true, true);
    expect(add).toBe(ROW_H);
    const block = { top: WORD_TOP, height: WORD_H };
    expect(wordLabelTop("above", block)).toBeGreaterThanOrEqual(0);
    expect(wordLabelTop("below", block) + WORD_LABEL_H).toBeLessThanOrEqual(add);
  });
  it.each([true, false])("keeps the tracks' height, so no scrollbar comes, with Audio %s", (audio) => {
    const total = (ontoNew: boolean) => Object.values(addRowHeights(ontoNew, audio)).reduce((a, b) => a + b);
    expect(total(true)).toBe(total(false));
    expect(Math.min(...Object.values(addRowHeights(true, audio)))).toBeGreaterThanOrEqual(0);
  });
  it("without an Audio track takes the room from spare space below the tracks", () => {
    expect(addRowHeights(false, false)).toEqual({ add: ADD_H, wave: 0, spare: ROW_H - ADD_H });
    expect(addRowHeights(true, false)).toEqual({ add: ROW_H, wave: 0, spare: 0 });
  });
});

describe("wordBlockText", () => {
  const word = { text: "Fireshare", start: 1, end: 1.5 };

  it("is the word if it fits, else nothing", () => {
    expect(wordBlockText(word, 96, measure, false)).toBe("Fireshare");
    expect(wordBlockText(word, 95, measure, false)).toBeNull();
  });
  it("is the live times while an edge is dragged, if they fit, whether or not the word does", () => {
    // "1.00–1.50" is 9 letters, so as wide as the word.
    expect(wordBlockText({ ...word, text: "Donaudampfschiff" }, 96, measure, true)).toBe("1.00–1.50");
  });
  it("is the word while the times don't fit and the word does, so never a cut text", () => {
    expect(wordBlockText({ ...word, text: "so" }, 60, measure, true)).toBe("so");
    expect(wordBlockText(word, 95, measure, true)).toBeNull();
  });
});

describe("placeWordLabels", () => {
  // 100 px per second. A label is its text and 2 px on each side, and the next on its line comes 2 px after it.
  const placed = (words: [text: string, start: number, end: number, speaker?: string][], duration = 60) =>
    [...placeWordLabels(words.map(([text, start, end, speaker = "a"]) => ({ id: text, text, start, end, speaker })), { pxPerSecond: 100, duration }, measure)].map(
      ([id, { line, left, width }]) => `${id} ${line} ${left}–${left + width}`,
    );

  it("centres a label above its block", () => {
    expect(placed([["word", 1, 1.2]])).toEqual(["word above 88–132"]);
  });
  it("gives none to a word that fits its block", () => {
    expect(placed([["word", 1, 1.5]])).toEqual([]);
  });
  it("alternates between the lines where the words are close", () => {
    expect(placed([["one", 1, 1.2], ["two", 1.2, 1.4], ["six", 1.4, 1.6], ["ten", 1.6, 1.8]])).toEqual([
      "one above 93–127",
      "two below 113–147",
      "six above 133–167",
      "ten below 153–187",
    ]);
  });
  it("moves a label where it is moved less, and it still touches its block", () => {
    // Above ends at 129, below at 141.
    expect(placed([["one", 1, 1.2], ["two", 1.14, 1.34], ["six", 1.2, 1.4]])).toEqual(["one above 93–127", "two below 107–141", "six above 129–163"]);
  });
  it("gives none to a word whose label would be moved past its block, and goes on with the next", () => {
    expect(placed([["chicken", 1, 1.05], ["Fireshare", 1.05, 1.1], ["no", 1.1, 1.15], ["yes", 1.6, 1.8]])).toEqual([
      "chicken above 65.5–139.5",
      "Fireshare below 60.5–154.5",
      "yes above 153–187",
    ]);
  });
  it("places by start, whatever the order of the words", () => {
    expect(placed([["two", 1.2, 1.4], ["one", 1, 1.2]])).toEqual(["one above 93–127", "two below 113–147"]);
  });
  it("keeps two Speakers in Crosstalk apart", () => {
    expect(placed([["one", 1, 1.2, "a"], ["two", 1.05, 1.25, "b"]])).toEqual(["one above 93–127", "two above 98–132"]);
  });
  it("stays on the lane at either end of the clip", () => {
    expect(placed([["first", 0, 0.1], ["last", 1.9, 2]], 2)).toEqual(["first above 0–54", "last above 156–200"]);
  });
  it("gives none to a word whose label would be pushed past the clip's end on both lines", () => {
    expect(placed([["chicken", 1.5, 1.55], ["chicken2", 1.7, 1.75], ["yes", 1.98, 2]], 2)).toEqual(["chicken above 115.5–189.5", "chicken2 below 116–200"]);
  });
  it("takes the line that has room inside the clip", () => {
    // Above ends at 191.5 and leaves no room before 200; below is free.
    expect(placed([["chicken", 1.5, 1.55], ["yes", 1.98, 2]], 2)).toEqual(["chicken above 115.5–189.5", "yes below 166–200"]);
  });
  it("gives none to a word longer than the whole clip", () => {
    expect(placed([["Fireshare", 0, 0.5]], 0.5)).toEqual([]);
  });
});

describe("wheelIntent", () => {
  const wheel = (over: Partial<Parameters<typeof wheelIntent>[0]>) =>
    wheelIntent({ deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, ...over });
  it("zooms with a plain wheel: down zooms out, up zooms in", () => {
    expect(wheel({ deltaY: 100 })).toEqual({ zoom: Math.exp(0.15) });
    expect(wheel({ deltaY: -100 })).toEqual({ zoom: Math.exp(-0.15) });
  });
  it("counts a wheel in lines as 16 px a line", () => {
    expect(wheel({ deltaY: 3, deltaMode: 1 })).toEqual(wheel({ deltaY: 48 }));
  });
  it("zooms the same way with Ctrl or Cmd held", () => {
    expect(wheel({ deltaY: 100, ctrlKey: true })).toEqual(wheel({ deltaY: 100 }));
    expect(wheel({ deltaY: 100, metaKey: true })).toEqual(wheel({ deltaY: 100 }));
  });
  it("scales up a pinch's small deltas so it is not sluggish", () => {
    const pinch = wheel({ deltaY: -4, ctrlKey: true });
    const plain = wheel({ deltaY: -4 });
    if (!("zoom" in pinch) || !("zoom" in plain)) throw new Error("expected zooms");
    expect(pinch.zoom).toBeLessThan(plain.zoom);
    expect(pinch.zoom).toBeLessThan(0.97);
  });
  it("pans with Shift+wheel", () => {
    expect(wheel({ deltaY: 40, shiftKey: true })).toEqual({ pan: 40 });
    expect(wheel({ deltaX: 25, shiftKey: true })).toEqual({ pan: 25 });
  });
  it("pans with a sideways swipe", () => {
    expect(wheel({ deltaX: -30, deltaY: 4 })).toEqual({ pan: -30 });
  });
});

// Ported from Fireshare's laneLayout.test.js (e0b3d6d9) "zoneAt" / "wordsInRect" / "gestureFor".
describe("zoneAt", () => {
  it("tells the Speaker rows from everything else, where only time counts", () => {
    const rows = speakerRows(2);
    expect(zoneAt(rows, -1)).toBe("time");
    expect([0, 57, 58, 115].map((y) => zoneAt(rows, y))).toEqual(["row", "row", "row", "row"]);
    expect(zoneAt(rows, rows.rowsEnd)).toBe("time");
    expect(zoneAt(rows, rows.height + 10)).toBe("time");
  });
});

describe("wordsInRect (a Shift+drag rectangle)", () => {
  const labels = ["speaker_0", "speaker_1"];
  const l = speakerRows(2);
  const words = [
    { id: "a", speaker: "speaker_0", start: 0, end: 1 },
    { id: "b", speaker: "speaker_0", start: 2, end: 3 },
    { id: "c", speaker: "speaker_1", start: 0.5, end: 1.5 },
    { id: "d", speaker: "speaker_1", start: 4, end: 5 },
  ];
  const ids = (r: { a: number; b: number; y0: number; y1: number }) => wordsInRect(words, labels, l, r).sort();
  it("takes the blocks the rectangle touches in time and rows", () => {
    expect(ids({ a: 0.9, b: 2.1, y0: 2, y1: 84 })).toEqual(["a", "b", "c"]);
  });
  it("takes only the rows it spans", () => {
    expect(ids({ a: 0, b: 6, y0: 64, y1: 74 })).toEqual(["c", "d"]);
  });
  it("counts a touching edge and takes the rectangle in any corner order", () => {
    expect(ids({ a: 1, b: 0.9, y0: 69, y1: 20 })).toEqual(["a", "c"]);
  });
  it("selects nothing from a rectangle above the rows, or words of no row", () => {
    expect(ids({ a: 0, b: 9, y0: -20, y1: -5 })).toEqual([]);
    expect(wordsInRect([{ id: "x", speaker: "speaker_9", start: 0, end: 1 }], labels, l, { a: 0, b: 1, y0: 0, y1: 200 })).toEqual([]);
  });
});

describe("gestureFor", () => {
  const base = { zone: "row", shift: false } as const;
  it("routes a pointer-down to its gesture", () => {
    expect(gestureFor({ ...base, boundary: true })).toBe("boundary");
    expect(gestureFor({ ...base, onWord: true, handle: true })).toBe("handle");
    expect(gestureFor({ ...base, onWord: true })).toBe("word");
    expect(gestureFor({ ...base, onWord: true, shift: true })).toBe("toggle");
    expect(gestureFor({ ...base, onTurn: true })).toBe("turn");
    expect(gestureFor({ ...base })).toBe("row-empty");
    expect(gestureFor({ ...base, shift: true })).toBe("marquee");
    expect(gestureFor({ ...base, onTurn: true, shift: true })).toBe("marquee");
  });
  it("selects a time range outside the Speaker rows", () => {
    expect(gestureFor({ zone: "time", shift: false })).toBe("range");
    expect(gestureFor({ zone: "time", shift: true })).toBe("range");
  });
});

describe("menuTargetFor", () => {
  it("is word on a block, empty on a Speaker row, nothing elsewhere", () => {
    expect(menuTargetFor({ zone: "row", onWord: true })).toBe("word");
    expect(menuTargetFor({ zone: "row", onWord: false })).toBe("empty");
    expect(menuTargetFor({ zone: "time", onWord: false })).toBeNull();
  });
});

describe("menuEntries", () => {
  const labels = ["a", "b"];
  const nameOf = (l: string) => ({ a: "Ann", b: "Bob" })[l] ?? l;
  const base = { labels, nameOf, editable: true, blocked: () => false, splitKey: "Alt+N" };
  const rows = (e: ReturnType<typeof menuEntries>) => e.map((x) => [x.id, x.label, x.key, x.disabled]);

  it("lists the five word actions with their keys, all enabled, for one word", () => {
    expect(rows(menuEntries({ ...base, target: "word", count: 1 }))).toEqual([
      ["edit", "Edit text", "Enter", false],
      ["delete", "Delete", "Del", false],
      ["move", "Move to Speaker", "1–9 / Alt+N", false],
      ["insert", "Insert word after", "", false],
      ["play", "Play these words", "", false],
    ]);
  });

  it("disables Edit text and Insert word after for several words", () => {
    const e = menuEntries({ ...base, target: "word", count: 3 });
    expect(e.filter((x) => x.disabled).map((x) => x.id)).toEqual(["edit", "insert"]);
  });

  it("lists every Speaker with its number key, then New Speaker with its own", () => {
    const move = menuEntries({ ...base, target: "word", count: 1 }).find((x) => x.id === "move");
    expect(move?.submenu).toEqual([
      { id: "a", label: "Ann", key: "1", speaker: "a", disabled: false },
      { id: "b", label: "Bob", key: "2", speaker: "b", disabled: false },
      { id: "new", label: "New Speaker", key: "Alt+N", speaker: null, disabled: false },
    ]);
  });

  it("gives a tenth Speaker no key", () => {
    const many = Array.from({ length: 10 }, (_, i) => `s${i}`);
    const move = menuEntries({ ...base, labels: many, target: "word", count: 1 }).find((x) => x.id === "move");
    expect(move?.submenu?.[8].key).toBe("9");
    expect(move?.submenu?.[9].key).toBe("");
  });

  it("disables a Speaker the words would clash on", () => {
    const move = menuEntries({ ...base, blocked: (l) => l === "b", target: "word", count: 2 }).find((x) => x.id === "move");
    expect(move?.submenu?.map((i) => [i.id, i.disabled])).toEqual([["a", false], ["b", true], ["new", false]]);
  });

  it("offers only Add word here on empty row space", () => {
    expect(rows(menuEntries({ ...base, target: "empty", count: 0 }))).toEqual([["add", "Add word here", "Drag", false]]);
  });

  it("disables everything that edits when the lane is read-only, but not playing", () => {
    const e = menuEntries({ ...base, editable: false, target: "word", count: 1 });
    expect(e.filter((x) => !x.disabled).map((x) => x.id)).toEqual(["play"]);
    expect(menuEntries({ ...base, editable: false, target: "empty", count: 0 })[0].disabled).toBe(true);
  });
});

describe("segmentBoxes", () => {
  const toX = (t: number) => t * 2;
  it("has one box per segment", () => {
    expect(segmentBoxes([{ startS: 10, endS: 20 }, { startS: 30, endS: 45 }], toX, 4)).toEqual([
      { x: 20, w: 20 },
      { x: 60, w: 30 },
    ]);
  });
  it("draws a short segment at the least width", () => {
    expect(segmentBoxes([{ startS: 10, endS: 11 }], toX, 4)).toEqual([{ x: 20, w: 4 }]);
  });
});

describe("itemInTime", () => {
  const starts = [50, 10, 30];
  it("finds the nearest start on either side, in any order", () => {
    expect(itemInTime(starts, 1, 20)).toBe(2);
    expect(itemInTime(starts, -1, 20)).toBe(1);
  });
  it("finds none past the ends", () => {
    expect(itemInTime(starts, 1, 50)).toBe(-1);
    expect(itemInTime(starts, -1, 10)).toBe(-1);
    expect(itemInTime([], 1, 0)).toBe(-1);
  });
  it("leaves out the one playback runs on from, so that going back leaves it", () => {
    expect(itemInTime(starts, -1, 31.5)).toBe(2);
    expect(itemInTime(starts, -1, 31.5, 2)).toBe(1);
  });
});
