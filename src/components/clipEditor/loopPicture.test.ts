import { afterEach, expect, it, vi } from "vitest";
import { createLoopPicture } from "./loopPicture";

afterEach(() => vi.unstubAllGlobals());

/** A stand-in video of 1920×1080 in a player 960 px wide, and what was drawn of it. */
function setup() {
  vi.stubGlobal("devicePixelRatio", 1);
  const video = Object.assign(new EventTarget(), { seeking: false, readyState: 4, videoWidth: 1920, videoHeight: 1080, clientWidth: 960 });
  const drawn: number[][] = [];
  const canvas = { hidden: true, width: 0, height: 0, getContext: () => ({ drawImage: (_: unknown, ...at: number[]) => drawn.push(at) }) };
  const state = { looping: true };
  const picture = createLoopPicture(video as unknown as HTMLVideoElement, canvas as unknown as HTMLCanvasElement, () => state.looping);
  const tells = (event: string) => video.dispatchEvent(new Event(event));
  return { video, drawn, canvas, state, picture, tells };
}

it("covers the video from before the loop's first seek, and changes with each finished one", () => {
  const { video, drawn, canvas, picture, tells } = setup();
  picture.cover();
  expect([canvas.hidden, drawn]).toEqual([false, [[0, 0, 960, 540]]]);
  video.seeking = true;
  picture.cover();
  expect(drawn.length).toBe(1);
  video.seeking = false;
  tells("seeked");
  expect(drawn.length).toBe(2);
});

it("uncovers the video when the loop lets go of it, after a seek still under way", () => {
  const { video, canvas, state, picture, tells } = setup();
  picture.cover();
  state.looping = false;
  video.seeking = true;
  picture.release();
  expect(canvas.hidden).toBe(false);
  video.seeking = false;
  tells("seeked");
  expect(canvas.hidden).toBe(true);
  picture.cover();
  tells("play");
  expect(canvas.hidden).toBe(true);
});
