import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindClipVideo } from "../components/clipEditor/playback";
import { useUi } from "./ui";
import { followLevel, followVolume, silenceVideo } from "./volume";

/** Stands in for a `<video>`. Like WebKitGTK while paused, it can drop a mute it was given. */
class FakeVideo extends EventTarget {
  volume = 1;
  paused = true;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  /** How many times setting `muted` has no effect. */
  drops = 0;
  private stored = false;
  get muted() {
    return this.stored;
  }
  set muted(value: boolean) {
    if (this.drops > 0) this.drops--;
    else this.stored = value;
  }
  /** The webview puts an old value back and reports it. */
  revert(muted: boolean) {
    this.stored = muted;
    this.dispatchEvent(new Event("volumechange"));
  }
  play() {}
  pause() {}
}

const players = [
  {
    name: "the recording's player",
    show: (video: HTMLVideoElement) => followVolume(() => video),
  },
  {
    name: "the clip editor's player",
    show: (video: HTMLVideoElement) => {
      bindClipVideo(video);
      return () => bindClipVideo(null);
    },
  },
];

describe.each(players)("volume and mute of $name", ({ show }) => {
  let video: FakeVideo;
  let stop: () => void;
  const open = () => {
    stop = show(video as unknown as HTMLVideoElement);
  };
  const mute = () => useUi.getState().set({ muted: true });

  beforeEach(() => {
    useUi.getState().set({ volume: 1, muted: false });
    video = new FakeVideo();
  });
  afterEach(() => stop());

  it("sets the mute again when the video still reports the old value", () => {
    mute();
    video.drops = 1;
    open();
    expect(video.muted).toBe(true);
  });

  it("sets it again when the video goes back to the old value later", () => {
    mute();
    open();
    video.revert(false);
    expect(video.muted).toBe(true);
  });

  it.each(["play", "playing"])("applies volume and mute once more on `%s`", (event) => {
    useUi.getState().set({ volume: 0.5, muted: true });
    open();
    // Lost without a word.
    Object.assign(video, { stored: false, volume: 1 });
    video.dispatchEvent(new Event(event));
    expect(video.muted).toBe(true);
    expect(video.volume).toBe(0.25);
  });
});

it("follows the mute button while a video is shown", () => {
  useUi.getState().set({ muted: false });
  const video = new FakeVideo();
  const stop = followVolume(() => video as unknown as HTMLVideoElement);
  video.drops = 1;
  useUi.getState().set({ muted: true });
  expect(video.muted).toBe(true);
  stop();
});

describe("a video that something else plays the sound of", () => {
  it("stays quiet whatever is stored and however it reports back, then gets both again", () => {
    useUi.getState().set({ volume: 1, muted: false });
    const video = new FakeVideo();
    const el = video as unknown as HTMLVideoElement;
    const stop = followVolume(() => el);
    silenceVideo(el, true);
    expect([video.volume, video.muted]).toEqual([0, true]);
    video.revert(false);
    expect(video.muted).toBe(true);
    useUi.getState().set({ volume: 0.5 });
    video.dispatchEvent(new Event("play"));
    expect([video.volume, video.muted]).toEqual([0, true]);
    silenceVideo(el, false);
    expect([video.volume, video.muted]).toEqual([0.25, false]);
    stop();
  });

  it("the other sound follows the stored volume and mute", () => {
    useUi.getState().set({ volume: 0.5, muted: false });
    const levels: number[] = [];
    const stop = followLevel((l) => levels.push(l));
    useUi.getState().set({ muted: true });
    useUi.getState().set({ volume: 1, muted: false });
    stop();
    useUi.getState().set({ volume: 0.1 });
    expect(levels).toEqual([0.25, 0, 1]);
  });
});
