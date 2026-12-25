import { useMemo } from "react";
import { create } from "zustand";
import { currentWordIds, type Word } from "../../lib/correctionModel";
import { applyVolume, followVolume } from "../../state/volume";
import { laneSeek } from "./laneView";
import { createSpanPlayer, type SpanPlayer } from "./spanPlayer";

/**
 * Playback of the clip editor's video: time in seconds of the clip. One clip editor at a time.
 * `rate`, the speed button's choice, stays while the app runs: a new video element (another route,
 * the next clip) takes it over.
 */
export const useClipPlayback = create<{ t: number; playing: boolean; duration: number; rate: number }>(() => ({ t: 0, playing: false, duration: 0, rate: 1 }));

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

// The playhead reaching the end of a span being played pauses the video.
useClipPlayback.subscribe((s) => spans?.tick(s.t));

/** The video element the editor plays; `null` when it goes away. */
export function bindClipVideo(el: HTMLVideoElement | null) {
  spans?.dispose();
  video = el;
  ownSeek = false;
  spans = el ? createSpanPlayer(el) : null;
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
}

/** The video has yet to report a seek of the app's own, which the lane has been told of already. */
let ownSeek = false;

/** `word`: the word the seek selects, `byKey` if a key did (`laneSeek`). */
export function seekClip(t: number, word?: Word, byKey = false) {
  const target = Math.max(0, t);
  if (video) {
    ownSeek = true;
    video.currentTime = target;
  }
  useClipPlayback.setState({ t: target });
  laneSeek(target, word, byKey);
}

/** The video reports a seek to `t`. Only one of its player's controls is news to the lane. */
export function videoSeeked(t: number) {
  useClipPlayback.setState({ t });
  if (!ownSeek) laneSeek(t);
  ownSeek = false;
}

/**
 * Plays the clip from second `a` to second `b` and pauses there. The user pausing or seeking
 * meanwhile cancels the automatic pause. For the panel's "Play line", the lane's drop audition and
 * "Play these words".
 */
export function playSpan(a: number, b: number) {
  if (!spans || !video) return;
  const start = Math.max(0, a);
  ownSeek = video.currentTime !== start;
  spans.play(start, b);
  useClipPlayback.setState({ t: start });
  laneSeek(start);
}

export function toggleClip() {
  if (!video) return;
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}
