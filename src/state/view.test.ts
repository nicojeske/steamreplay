import { beforeEach, describe, expect, it } from "vitest";
import { followPlayhead, MIN_SPAN_S, reveal, useView, zoomBy, zoomFit, zoomToRange } from "./view";

// A 100 s recording. These pin the recording timeline's view behaviour.
const view = () => {
  const { viewStartS, viewEndS } = useView.getState();
  return [viewStartS, viewEndS];
};

beforeEach(() => useView.getState().reset(100));

describe("setView", () => {
  it("shows the range asked for", () => {
    useView.getState().setView(20, 40);
    expect(view()).toEqual([20, 40]);
  });
  it("keeps at least the smallest span, growing to the right", () => {
    useView.getState().setView(30, 30.5);
    expect(view()).toEqual([30, 30 + MIN_SPAN_S]);
  });
  it("stops at the start and the end of the recording, keeping the span", () => {
    useView.getState().setView(-5, 15);
    expect(view()).toEqual([0, 20]);
    useView.getState().setView(90, 110);
    expect(view()).toEqual([80, 100]);
  });
  it("never shows more than the whole recording", () => {
    useView.getState().setView(-50, 300);
    expect(view()).toEqual([0, 100]);
  });
});

describe("zoomBy", () => {
  it("zooms around a visible playhead, keeping it at the same place", () => {
    useView.getState().setView(20, 40);
    useView.getState().setPlayhead(25);
    zoomBy(0.5);
    expect(view()).toEqual([22.5, 32.5]);
  });
  it("zooms around the centre when the playhead is not visible", () => {
    useView.getState().setView(20, 40);
    useView.getState().setPlayhead(80);
    zoomBy(2);
    expect(view()).toEqual([10, 50]);
  });
});

describe("zoomFit and zoomToRange", () => {
  it("zoomFit shows the whole recording", () => {
    useView.getState().setView(20, 40);
    zoomFit();
    expect(view()).toEqual([0, 100]);
  });
  it("zoomToRange adds 15 % on each side", () => {
    zoomToRange(40, 60);
    expect(view()).toEqual([37, 63]);
  });
});

describe("reveal", () => {
  it("leaves a visible time alone", () => {
    useView.getState().setView(20, 40);
    reveal(30);
    expect(view()).toEqual([20, 40]);
  });
  it("centres a time outside the view", () => {
    useView.getState().setView(20, 40);
    reveal(70);
    expect(view()).toEqual([60, 80]);
    reveal(5);
    expect(view()).toEqual([0, 20]);
  });
});

describe("followPlayhead", () => {
  beforeEach(() => useView.getState().setView(20, 40));
  it("stays put while the playhead is in the first 90 % of the view", () => {
    useView.getState().setPlayhead(37.9);
    followPlayhead();
    expect(view()).toEqual([20, 40]);
  });
  it("pages once the playhead passes 90 %, landing it at 10 %", () => {
    useView.getState().setPlayhead(38.5);
    followPlayhead();
    expect(view()).toEqual([36.5, 56.5]);
  });
  it("jumps to a playhead before the view", () => {
    useView.getState().setPlayhead(10);
    followPlayhead();
    expect(view()).toEqual([8, 28]);
  });
  it("does nothing with follow off", () => {
    useView.getState().setFollow(false);
    useView.getState().setPlayhead(60);
    followPlayhead();
    expect(view()).toEqual([20, 40]);
  });
  it("a seek and a play turn follow back on", () => {
    useView.getState().setFollow(false);
    useView.getState().seek(50);
    expect(useView.getState().follow).toBe(true);
    useView.getState().setFollow(false);
    useView.getState().setPlaying(true);
    expect(useView.getState().follow).toBe(true);
  });
});

describe("setDuration", () => {
  it("keeps showing everything when the whole recording was shown", () => {
    useView.getState().setDuration(120);
    expect(view()).toEqual([0, 120]);
  });
  it("clamps a zoomed view into a shorter recording", () => {
    useView.getState().setView(70, 90);
    useView.getState().setDuration(80);
    expect(view()).toEqual([60, 80]);
  });
});
