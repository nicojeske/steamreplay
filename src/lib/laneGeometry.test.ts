import { describe, expect, it } from "vitest";
import {
  clampView,
  fitView,
  followView,
  laneHeightFit,
  laneLayout,
  limitsFor,
  MAX_PX_PER_SECOND,
  panBy,
  pxToTime,
  revealView,
  ROW_H,
  rowAtY,
  ticksBetween,
  tickStep,
  timeToPx,
  wheelIntent,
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
    expect(MAX_PX_PER_SECOND).toBeGreaterThanOrEqual(200);
    expect(MAX_PX_PER_SECOND).toBeLessThanOrEqual(600);
    expect(limitsFor(100, 1500)).toEqual({ duration: 100, minSpan: 1500 / MAX_PX_PER_SECOND });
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

describe("laneLayout", () => {
  it("stacks the ruler, one 44 px row per Speaker, the word ticks, Laughter and the scrollbar (Fireshare)", () => {
    const l = laneLayout(3, { words: true });
    expect(ROW_H).toBe(44);
    expect([0, 1, 2].map(l.rowTop)).toEqual([18, 62, 106]);
    expect(l.rowsEnd).toBe(150);
    expect(l.wordsY).toBe(150);
    expect(l.laughY).toBe(150 + 16);
    expect(l.trackHeight).toBe(150 + 16 + 14 + 4);
    expect(l.height).toBe(150 + 16 + 14 + 4 + 16);
  });
  it("makes room for a waveform below the rows when asked", () => {
    const l = laneLayout(3, { words: true, wave: true });
    expect(l.waveY).toBe(150 + 16);
    expect(l.laughY).toBe(150 + 16 + 48);
  });
  it("grows by one row height per Speaker (Fireshare)", () => {
    expect(laneLayout(4).height - laneLayout(3).height).toBe(44);
  });
});

describe("rowAtY", () => {
  const l = laneLayout(2, { words: true });
  it("gives the Speaker row under y (Fireshare)", () => {
    expect(rowAtY(l, 18)).toBe(0);
    expect(rowAtY(l, 61)).toBe(0);
    expect(rowAtY(l, 62)).toBe(1);
    expect(rowAtY(l, l.rowsEnd - 1)).toBe(1);
  });
  it("gives the first row above the rows (Fireshare)", () => {
    expect(rowAtY(l, 3)).toBe(0);
  });
  it("gives a new Speaker (rowCount) anywhere below the last row (Fireshare)", () => {
    expect(rowAtY(l, l.rowsEnd)).toBe(2);
    expect(rowAtY(l, l.laughY + 5)).toBe(2);
  });
});

describe("laneHeightFit", () => {
  it("fits every row and the lane's toolbar when the editor is tall (Fireshare)", () => {
    const l = laneLayout(2, { words: true });
    expect(laneHeightFit(l, 2000)).toBe(l.height + 60);
  });
  it("is capped at 60 % of the editor (Fireshare)", () => {
    expect(laneHeightFit(laneLayout(14), 1000)).toBe(600);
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
