import { useMemo } from "react";
import { create } from "zustand";
import { currentWordIds, type Span, type Word } from "../../lib/correctionModel";
import { applyVolume, followVolume } from "../../state/volume";
import { laneSeek } from "./laneView";
import { createLoopPicture } from "./loopPicture";
import { createLoopPlayer, type LoopPlayer } from "./loopPlayer";
import type { Sound } from "./loopRound";
import { createLoopSound } from "./loopSound";
import { createSpanPlayer, type SpanPlayer } from "./spanPlayer";

/**
 * Playback of the clip editor's video: time in seconds of the clip. One clip editor at a time.
 * `rate`, the speed button's choice, stays while the app runs: a new video element (another route,
 * the next clip) takes it over. `loop`: the selected words repeat (`loopPlayer.ts`).
 */
export const useClipPlayback = create<{ t: number; playing: boolean; duration: number; rate: number; loop: boolean }>(() => ({
  t: 0,
  playing: false,
  duration: 0,
  rate: 1,
  loop: false,
}));

/** The speed button's steps, in its order: faster first, then the slow ones. */
const RATES = [1, 1.5, 2, 0.5, 0.75];

/**
 * Ids of every word being spoken at the playhead (Crosstalk has several), earliest first. The
 * store is read as a joined string, so a tick that changes no current word re-renders nothing.
 */
export function useCurrentWordIds(words: readonly Word[]): readonly string[] {
  const key = useClipPlayback((s) => currentWordIds(words, s.t).join("\n"));
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}

let video: HTMLVideoElement | null = null;
// The transport's volume and mute.
followVolume(() => video);
let spans: SpanPlayer | null = null;
let picture: ReturnType<typeof createLoopPicture> | null = null;

// The playhead reaching the end of a span being played pauses the video.
useClipPlayback.subscribe((s) => spans?.tick(s.t));

/** Where the loop's sound comes from, and who is told that it can't be had. */
type SoundSource = { load: (from: number, to: number) => Promise<Sound>; onFail: (e: unknown) => void };

let source: SoundSource | null = null;
let loop: LoopPlayer | null = null;
/** The selected words' span as the tracks show it, and their ids. */
let loopSpan: Span | null = null;
let loopWords = "";
let loopFrame = 0;

/** Keeps the loop's playhead moving while it plays. */
function followLoop() {
  cancelAnimationFrame(loopFrame);
  if (!loop?.playing) return;
  loop.tick();
  loopFrame = requestAnimationFrame(followLoop);
}

/** Runs `change` on the loop, if there is one, and follows it from then on. */
function withLoop(change: (loop: LoopPlayer) => void) {
  if (!loop) return;
  if (!loop.owns) picture?.cover();
  change(loop);
  if (!loop.owns) picture?.release();
  if (loop.playing) {
    spans?.cancel();
    followLoop();
  }
}

/** The loop's player and sound for the video and the clip there are now; with only one of them there is none. */
let disposeLoop = () => {};
function renewLoop() {
  disposeLoop();
  disposeLoop = () => {};
  loop = null;
  const el = video;
  if (!el || !source) return;
  const { load, onFail } = source;
  const sound = createLoopSound(load, (e) => {
    setLoop(false);
    onFail(e);
  });
  const mine = createLoopPlayer({ sound, video: el, now: () => performance.now(), show: (at) => useClipPlayback.setState(at) });
  const { rate, loop: on } = useClipPlayback.getState();
  mine.setRate(rate);
  mine.setSpan(loopSpan, loopWords);
  // The video starts it when it can play (`startClip`).
  mine.switchTo(on, true);
  loop = mine;
  disposeLoop = () => {
    cancelAnimationFrame(loopFrame);
    mine.dispose();
    sound.dispose();
  };
}

/** The clip's sound for the loop; `null`: there is none, and no loop. */
export function bindLoopSound(next: SoundSource | null) {
  source = next;
  renewLoop();
}

/** Switches the loop on, which starts it if words are selected, or off, which stops it. */
export function setLoop(on: boolean) {
  if (on === useClipPlayback.getState().loop) return;
  useClipPlayback.setState({ loop: on });
  withLoop((l) => l.switchTo(on));
}

/** The span of the selected words `ids` as the tracks show it now, also while an edge is dragged; `null` without a selection. */
export function setLoopSpan(span: Span | null, ids = "") {
  loopSpan = span;
  loopWords = ids;
  withLoop((l) => l.setSpan(span, ids));
}

/** The loop is on and there is something to loop. */
export const isLooping = () => loop?.owns === true;

/** The video element the editor plays, and the canvas over it for the loop's picture; `null` when it goes away. */
export function bindClipVideo(el: HTMLVideoElement | null, canvas: HTMLCanvasElement | null = null) {
  spans?.dispose();
  picture?.dispose();
  picture = el && canvas && createLoopPicture(el, canvas, isLooping);
  video = el;
  ownSeek = false;
  spans = el ? createSpanPlayer(el) : null;
  renewLoop();
  if (!el) {
    useClipPlayback.setState({ t: 0, playing: false, duration: 0 });
    return;
  }
  applyVolume(el);
  applyRate(el);
}

/** `defaultPlaybackRate` too: loading a source resets the rate to it. */
function applyRate(el: HTMLVideoElement) {
  const { rate } = useClipPlayback.getState();
  el.defaultPlaybackRate = rate;
  el.playbackRate = rate;
}

/** The speed button: the next step. */
export function cycleRate() {
  const { rate } = useClipPlayback.getState();
  useClipPlayback.setState({ rate: RATES[(RATES.indexOf(rate) + 1) % RATES.length] });
  if (video) applyRate(video);
  withLoop((l) => l.setRate(useClipPlayback.getState().rate));
}

/** The video has yet to report a seek of the app's own, which the lane has been told of already. */
let ownSeek = false;

/** `word`: the word the seek selects, `byKey` if a key did (`laneSeek`). */
export function seekClip(t: number, word?: Word, byKey = false) {
  const target = Math.max(0, t);
  if (loop?.owns) withLoop((l) => l.seek(target));
  else if (video) {
    ownSeek = true;
    video.currentTime = target;
  }
  useClipPlayback.setState({ t: target });
  laneSeek(target, word, byKey);
}

/** The video reports where it is and whether it plays. While it only follows the loop, that says nothing. */
export function videoAt(at: { t: number; playing?: boolean }) {
  if (!loop?.owns) useClipPlayback.setState(at);
}

/** The video reports a seek to `t`. Only one of its player's controls is news to the lane. */
export function videoSeeked(t: number) {
  if (loop?.owns) return;
  useClipPlayback.setState({ t });
  if (!ownSeek) laneSeek(t);
  ownSeek = false;
}

/**
 * Plays the clip from second `a` to second `b` and pauses there. The user pausing or seeking
 * meanwhile cancels the automatic pause. For the panel's "Play line", the lane's drop audition and
 * "Play these words". The loop makes room for it, unless these are its words: then it plays them.
 */
export function playSpan(a: number, b: number) {
  if (!spans || !video) return;
  if (loop?.ready && loopSpan?.start === a && loopSpan.end === b) return withLoop((l) => l.restart());
  loop?.lend();
  const start = Math.max(0, a);
  ownSeek = video.currentTime !== start;
  spans.play(start, b);
  useClipPlayback.setState({ t: start });
  laneSeek(start);
}

/** The words just dropped at `a`..`b` play once. With the loop on they don't: it plays them anyway. */
export function playDropped(a: number, b: number) {
  if (!useClipPlayback.getState().loop) playSpan(a, b);
}

/** Playback goes on in a video element that took over from another. */
export function startClip() {
  if (loop?.owns) withLoop((l) => l.restart());
  else void video?.play().catch(() => {});
}

/** Space: plays or pauses the loop if there is something to loop, else the video. */
export function toggleClip() {
  if (!video) return;
  // Lent out, the video still plays something else.
  if (loop?.owns || (loop?.ready && video.paused)) withLoop((l) => l.toggle());
  else if (video.paused) void video.play().catch(() => {});
  else video.pause();
}
