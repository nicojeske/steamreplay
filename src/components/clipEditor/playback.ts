import { create } from "zustand";
import { useUi } from "../../state/ui";
import { laneSeek } from "./laneView";

/** Playback of the clip editor's video: time in seconds of the clip. One clip editor at a time. */
export const useClipPlayback = create<{ t: number; playing: boolean; duration: number }>(() => ({ t: 0, playing: false, duration: 0 }));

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
