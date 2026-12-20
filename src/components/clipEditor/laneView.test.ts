import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PX_PER_SECOND } from "../../lib/laneGeometry";
import {
  fitLane,
  laneFollowTick,
  lanePlaying,
  laneSeek,
  panLane,
  resetLane,
  scrollLaneTo,
  setLaneFollow,
  setLaneSize,
  useClipLaneView,
  zoomLaneAround,
  zoomLaneBy,
} from "./laneView";

// A 100 s Clip on a 1000 px track.
const view = () => {
  const { start, end } = useClipLaneView.getState();
  return [start, end];
};
const follow = () => useClipLaneView.getState().follow;

beforeEach(() => {
  resetLane();
  setLaneSize(100, 1000);
});

describe("the Clip lane's view", () => {
  it("opens showing the whole Clip, following", () => {
    expect(view()).toEqual([0, 100]);
    expect(follow()).toBe(true);
  });
  it("keeps showing the whole Clip when its duration becomes known", () => {
    setLaneSize(120, 1000);
    expect(view()).toEqual([0, 120]);
  });
  it("keeps a zoomed view when the track is resized", () => {
    zoomLaneAround(0.2, 50);
    setLaneSize(100, 800);
    expect(view()).toEqual([40, 60]);
  });
  it("zooms around a time, no further in than MAX_PX_PER_SECOND", () => {
    zoomLaneAround(0.5, 25);
    expect(view()).toEqual([12.5, 62.5]);
    zoomLaneAround(0.0001, 25);
    const [s, e] = view();
    expect(e - s).toBeCloseTo(1000 / MAX_PX_PER_SECOND, 9);
  });
  it("zooms the toolbar's way around a visible playhead, else around the centre", () => {
    zoomLaneAround(0.2, 50); // 40-60
    zoomLaneBy(0.5, 45);
    expect(view()).toEqual([42.5, 52.5]);
    zoomLaneBy(2, 90);
    expect(view()).toEqual([37.5, 57.5]);
  });
  it("pans by seconds and to a scrolled start", () => {
    zoomLaneAround(0.2, 50); // 40-60
    panLane(5);
    expect(view()).toEqual([45, 65]);
    scrollLaneTo(10);
    expect(view()).toEqual([10, 30]);
  });
  it("fits the whole Clip", () => {
    zoomLaneAround(0.2, 50);
    fitLane();
    expect(view()).toEqual([0, 100]);
  });
});

describe("following the playhead", () => {
  beforeEach(() => zoomLaneAround(0.2, 50)); // 40-60

  it("pages along while following", () => {
    lanePlaying();
    laneFollowTick(59);
    expect(view()).toEqual([57, 77]);
  });
  it("a manual pan, zoom or scroll pauses following", () => {
    for (const manual of [() => panLane(1), () => zoomLaneAround(0.9, 50), () => scrollLaneTo(41), () => fitLane()]) {
      setLaneFollow(true);
      manual();
      expect(follow()).toBe(false);
    }
    const before = view();
    laneFollowTick(99);
    expect(view()).toEqual(before);
  });
  it("the next play resumes following", () => {
    panLane(1);
    lanePlaying();
    expect(follow()).toBe(true);
  });
  it("a seek resumes following and brings the seek into view", () => {
    panLane(1); // 41-61
    laneSeek(90);
    expect(follow()).toBe(true);
    expect(view()).toEqual([80, 100]);
  });
  it("a seek inside the view leaves it alone", () => {
    laneSeek(45);
    expect(view()).toEqual([40, 60]);
  });
});
