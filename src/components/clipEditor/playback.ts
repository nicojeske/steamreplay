import { useMemo } from "react";
import { create } from "zustand";
import { currentWordIds, type Word } from "../../lib/correctionModel";
import { useUi } from "../../state/ui";
import { laneSeek } from "./laneView";
import { createSpanPlayer, type SpanPlayer } from "./spanPlayer";

/** Playback of the clip editor's video: time in seconds of the clip. One clip editor at a time. */
export const useClipPlayback = create<{ t: number; playing: boolean; duration: number }>(() => ({ t: 0, playing: false, duration: 0 }));

/**
 * Ids of every word being spoken at the playhead (Crosstalk has several), earliest first. The
 * store is read as a joined string, so a tick that changes no current word re-renders nothing.
 */
export function useCurrentWordIds(words: readonly Word[]): readonly string[] {
  const key = useClipPlayback((s) => currentWordIds(words, s.t).join("\n"));
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}

let video: HTMLVideoElement | null = null;
let spans: SpanPlayer | null = null;

// The playhead reaching the end of a span being played pauses the video.
useClipPlayback.subscribe((s) => spans?.tick(s.t));

/** The video element the editor plays; `null` when it goes away. */
export function bindClipVideo(el: HTMLVideoElement | null) {
  spans?.dispose();
  video = el;
  spans = el ? createSpanPlayer(el) : null;
  if (!el) {
    useClipPlayback.setState({ t: 0, playing: false, duration: 0 });
    return;
  }
  // The transport's volume and mute, squared as the recording player does.
  const { volume, muted } = useUi.getState();
  el.volume = Math.min(1, Math.max(0, volume)) ** 2;
  el.muted = muted;
}

export function seekClip(t: number) {
  const target = Math.max(0, t);
  if (video) video.currentTime = target;
  useClipPlayback.setState({ t: target });
  laneSeek(target);
}

/**
 * Plays the clip from second `a` to second `b` and pauses there. The user pausing or seeking
 * meanwhile cancels the automatic pause. For the panel's "Play line", the lane's drop audition and
 * "Play these words".
 */
export function playSpan(a: number, b: number) {
  if (!spans) return;
  const start = Math.max(0, a);
  spans.play(start, b);
  useClipPlayback.setState({ t: start });
  laneSeek(start);
}

export function toggleClip() {
  if (!video) return;
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}
