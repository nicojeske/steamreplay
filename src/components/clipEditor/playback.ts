import { useMemo } from "react";
import { create } from "zustand";
import { currentWordIds, type Word } from "../../lib/correctionModel";
import { useUi } from "../../state/ui";
import { laneSeek } from "./laneView";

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

/** The video element the editor plays; `null` when it goes away. */
export function bindClipVideo(el: HTMLVideoElement | null) {
  video = el;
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

export function toggleClip() {
  if (!video) return;
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}
