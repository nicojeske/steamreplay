import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackChunks } from "../bindings";
import { FULL_VOLUMES } from "./tracks";

/** The Tracks' players, in stream order, as far as `TrackSound` uses them. */
const players = vi.hoisted(() => [] as FakePlayer[]);
type FakePlayer = {
  el: FakeMedia;
  seeking: boolean;
  playing: boolean;
  seeks: number[];
  destroyed: boolean;
  onStatus: (s: { kind: "idle" } | { kind: "error"; message: string }) => void;
};

vi.mock("../bindings", () => ({ commands: {} }));
vi.mock("./msePlayer", () => ({
  trackSource: (_: string, __: unknown, stream: number) => stream,
  MsePlayer: class {
    seeking = false;
    seeks: number[] = [];
    destroyed = false;
    onStatus;
    constructor(
      readonly el: FakeMedia,
      opts: Pick<FakePlayer, "onStatus">,
    ) {
      this.onStatus = opts.onStatus;
      players.push(this);
    }
    get playing() {
      return !this.el.paused;
    }
    play() {
      void this.el.play();
    }
    pause() {
      this.el.pause();
    }
    seek(t: number) {
      this.seeks.push(t);
      this.el.currentTime = t;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

const { TrackSound } = await import("./trackSound");
const { useUi } = await import("../state/ui");

class FakeMedia extends EventTarget {
  volume = 1;
  muted = false;
  paused = true;
  ended = false;
  seeking = false;
  readyState = 4;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  buffered = { length: 1, start: () => 0, end: () => 180 };
  play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}

const chunks: TrackChunks = { mime: "audio/mp4", first: 1, count: 60, missing: [], chunkS: 3, v0: 0 };
let video: FakeMedia;
let main: { seeking: boolean; seek: (t: number) => void; play: () => void; pause: () => void };
let sound: InstanceType<typeof TrackSound>;
const onFailed = vi.fn();
const start = (volumes = FULL_VOLUMES, at = 10) => {
  video.currentTime = at;
  sound = new TrackSound(
    video as unknown as HTMLVideoElement,
    { id: "rec", chunks, volumes, at, main, onFailed },
    () => new FakeMedia() as unknown as HTMLMediaElement,
  );
};
/** Lets the picture and the running Tracks go on for `ms`. */
const run = (ms: number) => {
  for (let i = 0; i < ms; i += 50) {
    for (const m of [video, ...players.map((p) => p.el)]) if (!m.paused) m.currentTime += (0.05 * m.playbackRate);
    vi.advanceTimersByTime(50);
  }
};
const heard = () => players.map((p) => (p.el.muted ? 0 : p.el.volume));
const mixHeard = () => (video.muted ? 0 : video.volume);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3 });
  players.length = 0;
  onFailed.mockReset();
  useUi.getState().set({ volume: 1, muted: false });
  video = new FakeMedia();
  main = { seeking: false, seek: vi.fn((t: number) => void (video.currentTime = t)), play: vi.fn(() => void video.play()), pause: vi.fn(() => video.pause()) };
});
afterEach(() => {
  sound.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the sound of the Tracks", () => {
  it("takes the place of the Mix, each Track at its volume", () => {
    start({ game: 0, mic: 100, voice: 50, other: 100 });
    run(200);
    expect(heard()).toEqual([0, 1, 0.25, 1]);
    expect(mixHeard()).toBe(0);
  });

  it("follows a slider at once", () => {
    start();
    run(200);
    sound.setVolumes({ ...FULL_VOLUMES, mic: 0 });
    expect(heard()).toEqual([1, 0, 1, 1]);
  });

  it("follows the main volume and the mute", () => {
    start({ ...FULL_VOLUMES, voice: 50 });
    run(200);
    useUi.getState().set({ volume: 0.5 });
    expect(heard()).toEqual([0.25, 0.25, 0.0625, 0.25]);
    useUi.getState().set({ muted: true });
    expect([mixHeard(), ...heard()]).toEqual([0, 0, 0, 0, 0]);
  });

  it("leaves the Mix on while the Tracks load, but not one that was turned down", () => {
    start();
    expect([mixHeard(), ...heard()]).toEqual([1, 0, 0, 0, 0]);
    sound.destroy();
    start({ ...FULL_VOLUMES, game: 0 });
    expect(mixHeard()).toBe(0);
  });

  it("gives the Mix back when it ends", () => {
    start({ ...FULL_VOLUMES, game: 0 });
    run(200);
    sound.destroy();
    expect(mixHeard()).toBe(1);
  });

  it("gives the Mix back when a Track can't be played, and says so once", () => {
    start({ ...FULL_VOLUMES, game: 0 });
    run(200);
    players[1].onStatus({ kind: "error", message: "no decoder" });
    players[2].onStatus({ kind: "error", message: "no decoder" });
    expect(onFailed.mock.calls).toEqual([["no decoder"]]);
    expect(mixHeard()).toBe(1);
    expect(players.every((p) => p.destroyed)).toBe(true);
  });
});

describe("the Tracks and the picture", () => {
  it("play, pause and change speed together", () => {
    start();
    void video.play();
    expect(players.every((p) => p.playing)).toBe(true);
    video.playbackRate = 2;
    video.dispatchEvent(new Event("ratechange"));
    expect(players.map((p) => p.el.playbackRate)).toEqual([2, 2, 2, 2]);
    video.pause();
    expect(players.some((p) => p.playing)).toBe(false);
  });

  it("wait together for a picture that is loading", () => {
    start();
    void video.play();
    video.readyState = 2;
    video.dispatchEvent(new Event("waiting"));
    expect(players.some((p) => p.playing)).toBe(false);
    video.readyState = 4;
    video.dispatchEvent(new Event("playing"));
    expect(players.every((p) => p.playing)).toBe(true);
  });

  it("jump together, also when the player moves the video by itself", () => {
    start();
    video.currentTime = 42;
    video.dispatchEvent(new Event("seeking"));
    expect(players.map((p) => p.el.currentTime)).toEqual([42, 42, 42, 42]);
  });

  it("are put right together with the video after they ran off", () => {
    start();
    void video.play();
    run(2000);
    for (const { el } of players) el.currentTime += 0.13;
    run(2000);
    expect(main.seek).toHaveBeenCalledTimes(1);
    for (const { el } of players) expect(Math.abs(el.currentTime - video.currentTime)).toBeLessThan(0.02);
  });

  it("are put right when only one of them ran off", () => {
    start();
    void video.play();
    run(2000);
    players[3].el.currentTime += 0.08;
    run(2000);
    expect(main.seek).toHaveBeenCalledTimes(1);
    expect(Math.abs(players[3].el.currentTime - video.currentTime)).toBeLessThan(0.02);
  });

  it("are left alone when a single comparison is off, or by less than people notice", () => {
    start();
    void video.play();
    run(2000);
    for (const { el } of players) el.currentTime += 0.13;
    run(200);
    for (const { el } of players) el.currentTime -= 0.2;
    run(4000);
    expect(main.seek).not.toHaveBeenCalled();
  });

  it("are not put right for ever when that doesn't help", () => {
    start();
    void video.play();
    for (let i = 0; i < 200; i++) {
      players.forEach(({ el }) => (el.currentTime = video.currentTime + 0.1));
      run(100);
    }
    expect(main.seek).toHaveBeenCalledTimes(3);
  });

  it("are put right after a jump, however often they were before", () => {
    start();
    void video.play();
    const runOff = () => {
      for (let i = 0; i < 30; i++) {
        players.forEach(({ el }) => (el.currentTime = video.currentTime + 0.1));
        run(100);
      }
    };
    runOff();
    runOff();
    runOff();
    expect(main.seek).toHaveBeenCalledTimes(3);
    video.currentTime = 40;
    sound.seek(40);
    // All the tries again: where it lands is off about half the time, and so is where a try lands.
    runOff();
    runOff();
    runOff();
    expect(main.seek).toHaveBeenCalledTimes(6);
  });

  it("are sent to one time with the video once they run at a new speed, not along with it", () => {
    start();
    void video.play();
    run(1000);
    video.playbackRate = 2;
    video.dispatchEvent(new Event("ratechange"));
    expect(players.map((p) => p.el.playbackRate)).toEqual([2, 2, 2, 2]);
    run(300);
    expect(main.seek).not.toHaveBeenCalled();
    run(3000);
    expect(main.seek).toHaveBeenCalledTimes(1);
  });

  it("a Track that stayed at the old speed is given the new one again", () => {
    start();
    void video.play();
    run(1000);
    const { el } = players[2];
    // It says 1x and runs at 4x until it gets another speed than the one it has.
    let rate = 1;
    let real = 4;
    Object.defineProperty(el, "playbackRate", { get: () => rate, set: (r: number) => { if (r !== rate) real = r; rate = r; } });
    for (let i = 0; i < 100; i++) {
      run(50);
      if (!el.paused) el.currentTime += 0.05 * (real - rate);
    }
    expect([rate, real]).toEqual([1, 1]);
    expect(Math.abs(el.currentTime - video.currentTime)).toBeLessThan(0.02);
  });

  it("a Track behind a gap in its sound waits there for the picture", () => {
    start();
    void video.play();
    run(500);
    const { el, seeks } = players[1];
    const before = seeks.length;
    // Its player has jumped over the missing chunk, 12 to 15 s.
    el.buffered = { length: 1, start: () => 15, end: () => 180 };
    el.currentTime = 15;
    run(1000);
    expect(el.currentTime).toBeLessThan(15.3);
    expect(el.paused).toBe(true);
    expect(seeks.length).toBe(before);
    run(5000);
    expect(el.paused).toBe(false);
    expect(Math.abs(el.currentTime - video.currentTime)).toBeLessThan(0.1);
  });

  it("the video pauses with a Track that a media key paused", () => {
    start();
    void video.play();
    run(1000);
    players[0].el.pause();
    expect(main.pause).toHaveBeenCalledTimes(1);
    expect(players.some((p) => p.playing)).toBe(false);
  });

  it("the video plays with a Track that a media key started, but not with one that starts late", () => {
    start();
    void video.play();
    run(1000);
    video.pause();
    run(100);
    void players[0].el.play();
    expect(main.play).not.toHaveBeenCalled();
    run(3000);
    void players[0].el.play();
    expect(main.play).toHaveBeenCalledTimes(1);
    expect(players.every((p) => p.playing)).toBe(true);
  });
});
