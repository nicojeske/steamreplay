import { describe, expect, it } from "vitest";
import { createLoopPlayer, type LoopSound } from "./loopPlayer";
import type { SpanVideo } from "./spanPlayer";

/** A loop on a stand-in sound, video and clock. `time` is the clock, in seconds. */
function setup({ loading = false } = {}) {
  let time = 100;
  const heard = { plays: [] as { a: number; b: number; rate: number; offset: number }[], since: null as number | null, loading };
  /** As the real one: the words and 0.4 s of silence, over and over. */
  const at = () => {
    const { a, b, rate, offset } = heard.plays[heard.plays.length - 1];
    return (offset + (heard.since === null || heard.loading ? 0 : time - heard.since)) % ((b - a) / rate + 0.4);
  };
  const sound: LoopSound = {
    play: ({ start, end }, rate, offset) => {
      heard.plays.push({ a: start, b: end, rate, offset });
      heard.since = time;
    },
    stop: () => (heard.since = null),
    at,
  };
  const video = Object.assign(new EventTarget(), {
    currentTime: 0,
    paused: true,
    seeking: false,
    play() {
      video.paused = false;
    },
    pause() {
      video.paused = true;
    },
  }) satisfies SpanVideo & { seeking: boolean };
  const shown = { t: 0, playing: false };
  const loop = createLoopPlayer({ sound, video, now: () => time * 1000, show: (s) => Object.assign(shown, s) });
  return {
    loop,
    video,
    shown,
    /** The sound started so far; the last one. */
    plays: heard.plays,
    last: () => heard.plays[heard.plays.length - 1],
    sounds: () => heard.since !== null,
    loaded: () => {
      heard.loading = false;
      heard.since = time;
    },
    /** The clock moves on in steps of a frame. */
    wait: (seconds: number) => {
      const end = time + seconds;
      while (time < end - 1e-9) {
        time = Math.min(end, time + 1 / 60);
        loop.tick();
      }
    },
  };
}
const WORD = { start: 2, end: 2.2 };
const NEXT = { start: 3, end: 3.5 };

/** The loop on, with a word selected. */
function looping(options?: { loading?: boolean }) {
  const s = setup(options);
  s.loop.setSpan(WORD);
  s.loop.switchTo(true);
  return s;
}

describe("the loop on a selection", () => {
  it("does nothing while it is off", () => {
    const s = setup();
    s.loop.setSpan(WORD);
    s.wait(1);
    expect([s.plays.length, s.loop.owns]).toEqual([0, false]);
  });

  it("plays the words, then 0.4 s of silence, then the words again", () => {
    const s = looping();
    expect(s.last()).toEqual({ a: 2, b: 2.2, rate: 1, offset: 0 });
    expect(s.shown.playing).toBe(true);
    s.wait(0.1);
    expect(s.shown.t).toBeCloseTo(2.1);
    s.wait(0.2); // 0.3 s in: silence, the playhead waits at the end, still on the word
    expect(s.shown.t).toBeCloseTo(2.199, 5);
    expect(s.shown.playing).toBe(true);
    s.wait(0.28);
    expect(s.shown.t).toBeCloseTo(2.199, 5);
    s.wait(0.07); // 0.65 s in: 0.05 s into the second round
    expect(s.shown.t).toBeCloseTo(2.05);
    s.wait(6); // ten rounds later
    expect(s.shown.t).toBeCloseTo(2.05);
    expect(s.plays.length).toBe(1);
  });

  it("plays the words at the chosen speed, but the silence stays as long", () => {
    const s = setup();
    s.loop.setRate(0.5);
    s.loop.setSpan(WORD);
    s.loop.switchTo(true);
    s.wait(0.3);
    expect(s.shown.t).toBeCloseTo(2.15);
    s.wait(0.45); // 0.75 s in: the words took 0.4 s
    expect(s.shown.t).toBeCloseTo(2.199, 5);
    s.wait(0.15); // 0.9 s in: 0.1 s into the second round
    expect(s.shown.t).toBeCloseTo(2.05);
    s.loop.setRate(1);
    expect(s.last()).toEqual({ a: 2, b: 2.2, rate: 1, offset: 0 });
  });

  it("shows the start until the sound is there", () => {
    const s = looping({ loading: true });
    s.wait(0.5);
    expect(s.shown).toEqual({ t: 2, playing: true });
    s.loaded();
    s.wait(0.1);
    expect(s.shown.t).toBeCloseTo(2.1);
  });

  it("keeps the video paused and its picture at the playhead, one seek after the other", () => {
    const s = setup();
    s.video.play();
    s.loop.setSpan(WORD);
    s.loop.switchTo(true);
    expect([s.video.currentTime, s.video.paused]).toEqual([2, true]);
    s.video.seeking = true;
    s.wait(0.1);
    expect(s.video.currentTime).toBe(2);
    s.video.seeking = false;
    s.wait(0.02);
    expect(s.video.currentTime).toBeCloseTo(2.12);
    expect(s.video.paused).toBe(true);
  });
});

describe("changing what is looped", () => {
  it("takes new times at once, during the words and during the silence", () => {
    const s = looping();
    s.wait(0.1);
    s.loop.setSpan({ start: 2, end: 2.4 });
    expect(s.last()).toEqual({ a: 2, b: 2.4, rate: 1, offset: 0 });
    s.wait(0.75);
    expect(s.shown.t).toBeCloseTo(2.399, 5);
    s.loop.setSpan({ start: 1.9, end: 2.4 });
    expect(s.last()).toEqual({ a: 1.9, b: 2.4, rate: 1, offset: 0 });
    s.wait(0.1);
    expect(s.shown.t).toBeCloseTo(2);
  });

  it("during a drag restarts now and then, so that the words are heard, and ends up with the last times", () => {
    const s = looping();
    s.wait(1);
    for (let i = 1; i <= 60; i++) {
      s.loop.setSpan({ start: 2, end: 2.2 + i / 100 });
      s.wait(1 / 60);
    }
    expect(s.plays.length).toBe(3);
    s.wait(0.7);
    expect(s.last().b).toBeCloseTo(2.8);
  });

  it("starts other words at once, however soon after the last ones", () => {
    const s = looping();
    s.loop.setSpan(WORD, "a");
    s.wait(1);
    s.loop.setSpan(NEXT, "b");
    s.wait(0.1);
    s.loop.setSpan(WORD, "a");
    expect([s.plays.length, s.last().a]).toEqual([3, 2]);
    // The same words with new times wait, as during a drag.
    s.wait(0.1);
    s.loop.setSpan({ start: 2, end: 2.3 }, "a");
    expect(s.plays.length).toBe(3);
    s.wait(0.7);
    expect([s.plays.length, s.last().b]).toEqual([4, 2.3]);
  });

  it("doesn't start again for the same times", () => {
    const s = looping();
    s.wait(1);
    s.loop.setSpan({ ...WORD });
    expect(s.plays.length).toBe(1);
  });

  it("moves on to another selection, although the click on it seeks there first", () => {
    const s = looping();
    s.wait(1);
    s.loop.seek(3);
    s.loop.setSpan(NEXT);
    expect(s.last()).toEqual({ a: 3, b: 3.5, rate: 1, offset: 0 });
  });

  it("ends with the selection and leaves the playhead there; the switch stays on for the next one", () => {
    const s = looping();
    s.wait(0.1);
    s.loop.setSpan(null);
    expect([s.sounds(), s.shown.playing, s.loop.owns, s.video.paused]).toEqual([false, false, false, true]);
    expect(s.video.currentTime).toBeCloseTo(2.1);
    s.loop.setSpan(NEXT);
    expect(s.last()).toEqual({ a: 3, b: 3.5, rate: 1, offset: 0 });
    expect(s.shown.playing).toBe(true);
  });

  it("takes over from the video playing normally", () => {
    const s = setup();
    s.loop.switchTo(true);
    s.video.play();
    s.loop.setSpan(WORD);
    expect([s.sounds(), s.video.paused, s.loop.owns]).toEqual([true, true, true]);
  });
});

describe("pausing, seeking and switching off", () => {
  it("pauses and goes on where it was", () => {
    const s = looping();
    s.wait(0.1);
    s.loop.toggle();
    expect([s.sounds(), s.shown.playing, s.video.paused]).toEqual([false, false, true]);
    s.wait(1);
    expect(s.shown.t).toBeCloseTo(2.1);
    s.loop.toggle();
    expect(s.last().offset).toBeCloseTo(0.1);
    s.wait(0.05);
    expect(s.shown.t).toBeCloseTo(2.15);
  });

  it("paused during the silence, goes on with the start", () => {
    const s = looping();
    s.wait(0.4);
    s.loop.toggle();
    s.loop.toggle();
    expect(s.last().offset).toBe(0);
  });

  it("stays paused when the times or the selection change, and then plays the new ones", () => {
    const s = looping();
    s.wait(0.1);
    s.loop.toggle();
    s.loop.setSpan(NEXT);
    expect([s.sounds(), s.plays.length]).toEqual([false, 1]);
    s.loop.toggle();
    expect(s.last()).toEqual({ a: 3, b: 3.5, rate: 1, offset: 0 });
  });

  it("paused, has the playhead and the picture in the words it will play", () => {
    const s = looping();
    s.wait(0.18);
    s.loop.toggle();
    s.loop.setSpan({ start: 2, end: 2.1 });
    expect([s.shown, s.video.currentTime, s.sounds()]).toEqual([{ t: 2, playing: false }, 2, false]);
    s.loop.setSpan(NEXT);
    expect([s.shown, s.video.currentTime]).toEqual([{ t: 3, playing: false }, 3]);
  });

  it("a selection after there was none plays, also if the loop was paused before", () => {
    const s = looping();
    s.loop.toggle();
    s.loop.setSpan(null);
    s.loop.setSpan(NEXT);
    expect(s.sounds()).toBe(true);
  });

  it("can be on without playing yet, for a video that takes over from another", () => {
    const s = setup();
    s.loop.setSpan(WORD);
    s.loop.switchTo(true, true);
    expect([s.sounds(), s.loop.owns]).toEqual([false, true]);
    s.loop.toggle();
    expect(s.last()).toEqual({ a: 2, b: 2.2, rate: 1, offset: 0 });
  });

  it("after a seek within the words plays them from there, then from their start", () => {
    const s = looping();
    s.wait(0.02);
    s.loop.seek(2.1);
    expect(s.shown.t).toBe(2.1);
    s.wait(0.05);
    expect(s.shown.t).toBeCloseTo(2.15);
    s.wait(0.5); // 0.1 s of words and 0.4 s of silence are over
    expect(s.shown.t).toBeCloseTo(2.05);
  });

  it("after a seek elsewhere shows that place for the silence, then starts again", () => {
    const s = looping();
    s.loop.seek(5);
    s.wait(0.3);
    expect(s.shown).toEqual({ t: 5, playing: true });
    s.wait(0.2);
    expect(s.shown.t).toBeCloseTo(2.1);
    expect(Math.abs(s.video.currentTime - 2.1)).toBeLessThan(0.05);
    s.wait(0.2); // the next silence is an ordinary one
    expect(s.shown.t).toBeCloseTo(2.199, 5);
  });

  it("a seek while paused moves the playhead only", () => {
    const s = looping();
    s.loop.toggle();
    s.loop.seek(2.15);
    expect([s.shown.t, s.sounds(), s.video.currentTime]).toEqual([2.15, false, 2.15]);
    s.loop.toggle();
    expect(s.last().offset).toBeCloseTo(0.15);
  });

  it("switched off, it is quiet at once", () => {
    const s = looping();
    s.wait(0.1);
    s.loop.switchTo(false);
    expect([s.sounds(), s.shown.playing, s.loop.owns, s.video.paused]).toEqual([false, false, false, true]);
    s.wait(2);
    expect(s.plays.length).toBe(1);
  });

  it("switched on again, plays even if it was paused when it went off", () => {
    const s = looping();
    s.loop.toggle();
    s.loop.switchTo(false);
    s.loop.switchTo(true);
    expect(s.sounds()).toBe(true);
  });

  it("lends the video for something else, until Space or another selection", () => {
    const s = looping();
    s.loop.lend();
    expect([s.sounds(), s.loop.owns]).toEqual([false, false]);
    s.wait(1);
    expect(s.plays.length).toBe(1);
    s.loop.setSpan(NEXT);
    expect([s.sounds(), s.loop.owns]).toEqual([true, true]);
    s.loop.lend();
    s.loop.toggle();
    expect([s.sounds(), s.last().offset]).toEqual([true, 0]);
  });

  it("disposed, it is quiet for good", () => {
    const s = looping();
    s.loop.dispose();
    s.wait(1);
    expect([s.sounds(), s.plays.length]).toEqual([false, 1]);
  });
});
