import { beforeEach, describe, expect, it } from "vitest";
import { NO_STEPS } from "../lib/cuts";
import {
  followPlayhead,
  goToMarker,
  goToMoment,
  MIN_SPAN_S,
  momentInTime,
  reveal,
  selectMoment,
  useView,
  zoomBy,
  zoomFit,
  zoomToRange,
} from "./view";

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
  it("still shows all of a recording that grew while the playhead was followed near its end", () => {
    useView.getState().reset(75);
    useView.getState().setPlayhead(71 + 1 / 3); // The view then starts at 1.4e-14.
    followPlayhead();
    useView.getState().setDuration(78);
    expect(useView.getState().viewEndS).toBe(78);
  });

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

const selected = () => {
  const { inS, outS, cuts } = useView.getState();
  return { inS, outS, cuts };
};

describe("setting an end past the other one", () => {
  beforeEach(() => useView.getState().setSelection(20, 40, [{ fromS: 25, toS: 30 }]));

  it("starts a new range to the end of the recording for an in point after the out point", () => {
    useView.getState().setIn(60);
    expect(selected()).toEqual({ inS: 60, outS: 100, cuts: [] });
    useView.getState().setOut(70);
    expect(selected()).toEqual({ inS: 60, outS: 70, cuts: [] });
  });

  it("starts a new range at 0 for an out point before the in point", () => {
    useView.getState().setOut(10);
    expect(selected()).toEqual({ inS: 0, outS: 10, cuts: [] });
  });

  it("leaves nothing of the old range's cuts to undo, nor a half-made cut", () => {
    useView.getState().editSelection({ inS: 20, outS: 40, cuts: [{ fromS: 25, toS: 30 }] }, { past: [{ inS: 20, outS: 40, cuts: [] }], future: [] });
    useView.getState().setCutFrom(35);
    useView.getState().setIn(60);
    expect(useView.getState().cutSteps).toEqual(NO_STEPS);
    expect(useView.getState().cutFromS).toBeNull();
  });

  it("keeps the cuts while the end stays on its side", () => {
    useView.getState().setIn(22);
    useView.getState().setOut(50);
    expect(selected()).toEqual({ inS: 22, outS: 50, cuts: [{ fromS: 25, toS: 30 }] });
  });

  it("still swaps the ends when one is dragged across the other", () => {
    useView.getState().dragSelection(40, 60);
    expect(selected()).toEqual({ inS: 40, outS: 60, cuts: [{ fromS: 25, toS: 30 }] });
  });
});

describe("going to a moment", () => {
  const byHand = () => useView.getState().setSelection(20, 40, [{ fromS: 25, toS: 30 }]);
  const none = { inS: null, outS: null, cuts: [] };

  it("plays it from its start and keeps the zoom", () => {
    useView.getState().setView(40, 60);
    const before = useView.getState().playSeq;
    goToMoment(0, 45);
    const { selectedSpike, seekTarget, playSeq } = useView.getState();
    expect({ selectedSpike, seekTarget }).toEqual({ selectedSpike: 0, seekTarget: 45 });
    expect(playSeq).toBe(before + 1);
    expect(view()).toEqual([40, 60]);
  });

  it("pans only when the moment is out of sight", () => {
    useView.getState().setView(40, 60);
    goToMoment(0, 80);
    expect(view()).toEqual([70, 90]);
  });

  it("clears a selection set by hand, with its cuts", () => {
    byHand();
    goToMoment(0, 45);
    expect(selected()).toEqual(none);
  });

  it("clears the selection on another moment and keeps it on the same one", () => {
    goToMoment(0, 45);
    byHand();
    goToMoment(0, 45);
    expect(selected()).toEqual({ inS: 20, outS: 40, cuts: [{ fromS: 25, toS: 30 }] });
    goToMoment(1, 70);
    expect(selected()).toEqual(none);
  });

  it("also clears on selecting a moment without playing it", () => {
    byHand();
    const before = useView.getState().playSeq;
    selectMoment(1);
    expect(selected()).toEqual(none);
    expect(useView.getState().playSeq).toBe(before);
  });

  it("counts as another moment again after a marker", () => {
    goToMoment(0, 45);
    byHand();
    goToMarker(70);
    expect(selected()).toEqual(none);
    expect(useView.getState().seekTarget).toBe(70);
    byHand();
    goToMoment(0, 45);
    expect(selected()).toEqual(none);
  });
});

describe("momentInTime", () => {
  // In rank order, as the analysis gives them.
  const moments = [{ startS: 50 }, { startS: 10 }, { startS: 80 }];

  it("finds the next and the previous one from the playhead", () => {
    useView.getState().setPlayhead(30);
    expect(momentInTime(moments, 1)).toBe(0);
    expect(momentInTime(moments, -1)).toBe(1);
  });

  it("answers -1 past the last one", () => {
    useView.getState().setPlayhead(90);
    expect(momentInTime(moments, 1)).toBe(-1);
  });

  it("goes back past the moment that is still playing", () => {
    goToMoment(0, 50);
    useView.getState().setPlayhead(52);
    expect(momentInTime(moments, -1)).toBe(1);
    expect(momentInTime(moments, 1)).toBe(2);
  });

  it("goes back to the moment's start after a seek", () => {
    goToMoment(0, 50);
    useView.getState().seek(60);
    expect(momentInTime(moments, -1)).toBe(0);
  });
});
