import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MsePlayer, type Source } from "./msePlayer";

vi.mock("../bindings", () => ({ commands: { previewPlayhead: vi.fn() } }));
vi.mock("./replay", () => ({ chunkUrl: vi.fn(), previewUrl: vi.fn() }));

const flush = () => new Promise((r) => setTimeout(r, 0));

class FakeSourceBuffer extends EventTarget {
  updating = false;
  mode = "";
  timestampOffset = 0;
  appendBuffer() {
    queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
  }
  remove() {
    queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
  }
}

class FakeMediaSource extends EventTarget {
  readyState = "open";
  duration = 0;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("sourceopen")));
  }
  addSourceBuffer() {
    return new FakeSourceBuffer();
  }
  endOfStream() {}
}

/** A video element as far as the player uses it; `play` and `pause` fire their events. */
class FakeVideo extends EventTarget {
  paused = true;
  seeking = false;
  currentTime = 0;
  error = null;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  set src(_: string) {
    this.paused = true;
  }
  play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {}
  load() {}
}

const source: Source = { kind: "original", segS: 3, count: 100, mimes: ["video/mp4"], init: null, offset: 0, urls: () => ["segment"] };

let video: FakeVideo;
let player: MsePlayer;
/** Answers the segment fetches made so far and lets the appends finish. */
let land: () => Promise<void>;
let now = 0;

beforeEach(() => {
  const waiting: (() => void)[] = [];
  vi.stubGlobal("MediaSource", FakeMediaSource);
  vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
  vi.stubGlobal("fetch", () => new Promise((resolve) => waiting.push(() => resolve({ status: 200, ok: true, arrayBuffer: async () => new ArrayBuffer(8) }))));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  now = 1000;
  video = new FakeVideo();
  player = new MsePlayer(video as unknown as HTMLVideoElement, { id: "rec", source, onStatus: () => {} });
  land = async () => {
    for (let i = 0; i < 5; i++) {
      await flush();
      waiting.splice(0).forEach((w) => w());
    }
    await flush();
  };
});

afterEach(() => {
  player.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Plays at 0 s, then clicks far away, so that a new MediaSource loads. */
const playThenJump = async () => {
  player.seek(0);
  await land();
  player.play();
  player.seek(120);
};

describe("pause while a seek loads", () => {
  it("plays on after the seek when nothing was pressed", async () => {
    await playThenJump();
    expect(player.playing).toBe(true);
    await land();
    expect(video.paused).toBe(false);
  });

  it("holds", async () => {
    await playThenJump();
    player.pause();
    expect(player.playing).toBe(false);
    await land();
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBe(120);
  });

  it("can be taken back before the seek lands", async () => {
    await playThenJump();
    player.pause();
    player.play();
    await land();
    expect(video.paused).toBe(false);
  });

  it("holds when the webview starts playing again by itself after a short seek", async () => {
    player.seek(0);
    await land();
    player.play();
    player.pause();
    now += 200;
    void video.play();
    expect(video.paused).toBe(true);
    // Long after, something else (a media key) may start it.
    now += 5000;
    void video.play();
    expect(video.paused).toBe(false);
  });
});

describe("a paused seek to just past a segment's last frame", () => {
  it("loads the next segment too, without which the video never gets there", async () => {
    const urls = vi.fn((s: number) => [`segment ${s}`]);
    player.destroy();
    player = new MsePlayer(video as unknown as HTMLVideoElement, { id: "rec", source: { ...source, urls }, onStatus: () => {} });
    // Segment 13 covers 39 to 42 s; its video ends a frame early.
    video.seeking = true;
    player.seek(41.995);
    await land();
    expect(urls.mock.calls.map(([s]) => s)).toEqual([13, 14]);
  });
});

describe("the seek a new video starts with", () => {
  /** Every value `currentTime` is set to. A set flushes the pipeline, also to where the video stands. */
  const watchSets = () => {
    const sets: number[] = [];
    let t = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => t,
      set: (v: number) => {
        t = v;
        sets.push(v);
      },
    });
    return sets;
  };

  it("leaves a video that stands there alone", async () => {
    const sets = watchSets();
    player.seek(0);
    await land();
    expect(sets).toEqual([]);
  });

  it("does so too where the first data begins just after the start", async () => {
    const sets = watchSets();
    player.seek(0);
    video.buffered = { length: 1, start: () => 0.023, end: () => 3 };
    await land();
    expect(sets).toEqual([]);
  });

  it("moves it to a place further in", async () => {
    const sets = watchSets();
    player.seek(120);
    await land();
    expect(sets).toEqual([120]);
  });
});

describe("footage that was deleted since the recording was opened", () => {
  /** Segments 1 to 4 are gone: 12 s, more than a stall in front of one missing chunk. */
  beforeEach(() => {
    const ranges = [
      [0, 3],
      [15, 18],
    ];
    video.buffered = { length: 2, start: (i: number) => ranges[i][0], end: (i: number) => ranges[i][1] } as unknown as typeof video.buffered;
  });

  it("is jumped over while the video plays", async () => {
    player.seek(0);
    await land();
    player.play();
    video.currentTime = 3.2;
    video.dispatchEvent(new Event("waiting"));
    expect(video.currentTime).toBeCloseTo(15.01);
  });

  it("is jumped over by a seek into it, also when paused", async () => {
    player.seek(0);
    await land();
    video.seeking = true; // As long as there is nothing at that time.
    player.seek(7);
    await land();
    expect(video.currentTime).toBeCloseTo(15.01);
    expect(video.paused).toBe(true);
  });
});

describe("a new MediaSource", () => {
  /** What the video was told, in order. */
  const recorded = () => {
    const told: string[] = [];
    let at = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => at,
      set: (t: number) => {
        at = t;
        told.push(`to ${t}`);
      },
    });
    vi.spyOn(FakeSourceBuffer.prototype, "appendBuffer").mockImplementation(function (this: FakeSourceBuffer) {
      told.push("append");
      queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
    });
    return told;
  };

  it("is told where to go before it gets footage, and not again after: WebKitGTK can lock up", async () => {
    const told = recorded();
    player.seek(121);
    await land();
    expect(told.slice(0, 2)).toEqual(["to 121", "append"]);
    expect(told.filter((t) => t !== "append")).toEqual(["to 121"]);
  });

  it("is not told to go to the start, where it stands", async () => {
    const told = recorded();
    player.seek(0);
    await land();
    expect(told.filter((t) => t !== "append")).toEqual([]);
  });
});
