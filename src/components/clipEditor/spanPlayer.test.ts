import { describe, expect, it } from "vitest";
import { createSpanPlayer, type SpanVideo } from "./spanPlayer";

/** A video that raises `seeking` for every seek and `pause` for every pause, as the element does. */
function fakeVideo({ quietSameSeek = false } = {}) {
  const v = new EventTarget() as SpanVideo & { time: number; plays: number };
  v.time = 0;
  v.plays = 0;
  v.paused = true;
  Object.defineProperty(v, "currentTime", {
    get: () => v.time,
    set: (t: number) => {
      if (quietSameSeek && t === v.time) return;
      v.time = t;
      v.dispatchEvent(new Event("seeking"));
    },
  });
  v.play = () => {
    v.paused = false;
    v.plays += 1;
    return Promise.resolve();
  };
  v.pause = () => {
    if (v.paused) return;
    v.paused = true;
    v.dispatchEvent(new Event("pause"));
  };
  return v;
}

/** Playback reaching second `t`: the playhead moves and the player is told. */
const reach = (v: ReturnType<typeof fakeVideo>, p: ReturnType<typeof createSpanPlayer>, t: number) => {
  v.time = t;
  p.tick(t);
};

describe("createSpanPlayer", () => {
  it("seeks to the start, plays, and pauses at the end", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    expect(v.time).toBe(2);
    expect(v.paused).toBe(false);
    reach(v, p, 3.9);
    expect(v.paused).toBe(false);
    reach(v, p, 4);
    expect(v.paused).toBe(true);
  });

  it("pauses at the end when the span starts at the playhead (no seek event fires)", () => {
    // The webview raises no `seeking` when currentTime is set to its current value.
    const v = fakeVideo({ quietSameSeek: true });
    v.time = 2;
    const p = createSpanPlayer(v);
    p.play(2, 4);
    reach(v, p, 4);
    expect(v.paused).toBe(true);
  });

  it("is not cancelled by its own seek", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    reach(v, p, 4.1);
    expect(v.paused).toBe(true);
  });

  it("is cancelled by a user seek: the video plays on past the end", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    v.currentTime = 3; // the user's seek
    reach(v, p, 9);
    expect(v.paused).toBe(false);
  });

  it("is cancelled by a user pause: starting playback again does not stop at the old end", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    v.pause();
    void v.play();
    reach(v, p, 9);
    expect(v.paused).toBe(false);
  });

  it("starts a new span over one still playing", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    p.play(10, 11);
    expect(v.time).toBe(10);
    reach(v, p, 4);
    expect(v.paused).toBe(false);
    reach(v, p, 11);
    expect(v.paused).toBe(true);
  });

  it("can play a second span after the first one ended", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(0, 1);
    reach(v, p, 1);
    p.play(5, 6);
    expect(v.paused).toBe(false);
    reach(v, p, 6);
    expect(v.paused).toBe(true);
  });

  it("stops listening once disposed", () => {
    const v = fakeVideo();
    const p = createSpanPlayer(v);
    p.play(2, 4);
    p.dispose();
    reach(v, p, 9);
    expect(v.paused).toBe(false);
  });
});
