import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PX_PER_SECOND } from "../../lib/laneGeometry";
import {
  fitLane,
  laneFollowTick,
  lanePlaying,
  laneSeek,
  panLane,
  resetLane,
  revealWordInLane,
  scrollLaneTo,
  setLaneFollow,
  setLaneSize,
  toggleLaneZoom,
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
  it("in a loop stays where it is while the playhead shows, and pages only once it doesn't", () => {
    lanePlaying();
    laneFollowTick(59, true);
    expect(view()).toEqual([40, 60]);
    laneFollowTick(61, true);
    expect(view()).toEqual([59, 79]);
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

describe("Z", () => {
  /** Z with the words from `start` to `end` to fit and the playhead at `playhead`. */
  const z = (start: number, end: number, playhead = start) => toggleLaneZoom({ start, end }, playhead);
  beforeEach(() => zoomLaneAround(0.6, 50)); // 20-80

  it("fits the words into the middle third", () => {
    z(40, 44);
    expect(view()).toEqual([36, 48]);
  });
  it("goes no further in than the lane does, with the words still in the middle", () => {
    z(50, 50.06);
    const [s, e] = view();
    expect(e - s).toBeCloseTo(1000 / MAX_PX_PER_SECOND, 9);
    expect((s + e) / 2).toBeCloseTo(50.03, 9);
  });
  it("shows the whole Clip for words that take more than a third of it", () => {
    z(10, 60);
    expect(view()).toEqual([0, 100]);
  });
  it("stays inside the Clip for words at its start", () => {
    z(0, 4);
    expect(view()).toEqual([0, 12]);
  });
  it("zooms out to words that take more than a third", () => {
    zoomLaneAround(0.1, 50); // 47-53
    z(49, 52);
    expect(view()).toEqual([46, 55]);
  });

  it("again goes back to the view before, whatever is selected by then", () => {
    z(40, 44);
    z(41, 42, 40);
    expect(view()).toEqual([20, 80]);
  });
  it("a third time zooms in again", () => {
    z(40, 44);
    z(40, 44);
    z(40, 44);
    expect(view()).toEqual([36, 48]);
  });
  it("goes back to the view before also when the playhead was out of it all along", () => {
    z(40, 44, 95);
    z(40, 44, 95);
    expect(view()).toEqual([20, 80]);
  });
  it("goes back to the zoom before with the playhead in view, once playback has moved on", () => {
    zoomLaneAround(0.5, 40); // 30-60
    z(40, 44, 40);
    z(40, 44, 75);
    expect(view()).toEqual([60, 90]);
  });
  it("goes back to the very view before while the playhead is still in it", () => {
    z(40, 44, 40);
    z(40, 44, 70);
    expect(view()).toEqual([20, 80]);
  });
  it("goes back without a word to zoom to", () => {
    z(40, 44);
    expect(toggleLaneZoom(null, 40)).toBe(true);
    expect(view()).toEqual([20, 80]);
  });
  it("does nothing without a word", () => {
    expect(toggleLaneZoom(null, 40)).toBe(false);
    expect(view()).toEqual([20, 80]);
  });

  it.each([
    ["a zoom", () => zoomLaneAround(0.9, 42)],
    ["a zoom by key", () => zoomLaneBy(1.6, 42)],
    ["a pan", () => panLane(1)],
    ["a scroll of the strip", () => scrollLaneTo(30)],
    ["Show the whole Clip", () => fitLane()],
  ])("%s by hand forgets the view before", (_, byHand) => {
    z(40, 44);
    byHand();
    z(60, 64);
    expect(view()).toEqual([56, 68]);
  });
  it("playback, a seek and a resize don't forget it", () => {
    z(40, 44);
    lanePlaying();
    laneFollowTick(47.5);
    laneSeek(70);
    setLaneSize(100, 900);
    z(40, 44, 70);
    expect(view()).toEqual([20, 80]);
  });
  it("another Clip starts without it", () => {
    z(40, 44);
    resetLane();
    setLaneSize(100, 1000);
    z(40, 44);
    expect(view()).toEqual([36, 48]);
  });

  it("holds the words in view while the Clip plays on, and follows again after going back", () => {
    lanePlaying();
    z(40, 44);
    laneFollowTick(55);
    expect(view()).toEqual([36, 48]);
    z(40, 44, 55);
    expect(follow()).toBe(true);
  });
  it("leaves following off if it was off before", () => {
    z(40, 44);
    z(40, 44);
    expect(follow()).toBe(false);
  });
});

describe("bringing the word the keys go to into view", () => {
  // 100 px per second, so the room for a label is 0.4 s.
  beforeEach(() => zoomLaneAround(0.1, 50)); // 45-55
  const shown = () => view().map((t) => Math.round(t * 1000) / 1000);
  const word = (start: number, end: number) => ({ start, end });

  it("leaves the lane while the whole word shows", () => {
    revealWordInLane(word(45.5, 54.5));
    expect(shown()).toEqual([45, 55]);
  });
  it("pans only as far as it takes to show a word past the right edge, with the zoom kept", () => {
    revealWordInLane(word(54.8, 55.2));
    expect(shown()).toEqual([45.6, 55.6]);
  });
  it("and one past the left edge", () => {
    revealWordInLane(word(40, 40.2));
    expect(shown()).toEqual([39.6, 49.6]);
  });
  it("stays inside the Clip", () => {
    revealWordInLane(word(0.1, 0.3));
    expect(shown()).toEqual([0, 10]);
  });
  it("shows the start of a word that is wider than the lane", () => {
    revealWordInLane(word(60, 80));
    expect(shown()).toEqual([59.6, 69.6]);
  });
  it("is not a move by hand: Z still goes back to the view before", () => {
    toggleLaneZoom(word(50, 50.5), 50);
    revealWordInLane(word(70, 70.5));
    toggleLaneZoom(null, 50);
    expect(shown()).toEqual([45, 55]);
  });

  it("a seek for a key brings the word in, rather than the playhead before it", () => {
    panLane(0); // by hand, so following is off
    laneSeek(54.5, word(54.9, 55.3), true);
    expect(shown()).toEqual([45.7, 55.7]);
    expect(follow()).toBe(true);
  });
  it("a click on a word that shows in part leaves the lane", () => {
    laneSeek(44.8, word(44.8, 45.2));
    laneSeek(54.9, word(54.9, 55.3));
    expect(shown()).toEqual([45, 55]);
  });
  it("a click on a word out of sight, in the transcript, brings it in", () => {
    laneSeek(70, word(70, 70.3));
    expect(shown()).toEqual([65, 75]);
  });
});
