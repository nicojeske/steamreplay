import { useUi } from "./ui";

/** The players whose events are listened to. */
const watched = new WeakSet<HTMLMediaElement>();

/**
 * Gives `video`, or the sound of the clip editor's loop, the stored volume and mute, which all players share, and keeps the stored mute on
 * it: on Linux the webview can lose a mute set while paused.
 */
export function applyVolume(video: HTMLMediaElement) {
  if (!watched.has(video)) {
    watched.add(video);
    // Playback starting: both once more.
    video.addEventListener("play", () => set(video));
    video.addEventListener("playing", () => set(video));
    // The video reporting an old value. Mute only: a volume it rounds would be set and reported for ever.
    video.addEventListener("volumechange", () => keepMute(video));
  }
  set(video);
}

function set(video: HTMLMediaElement) {
  const { volume } = useUi.getState();
  // Squared: a linear slider spends most of its travel on barely audible changes.
  video.volume = Math.min(1, Math.max(0, volume)) ** 2;
  keepMute(video);
}

/** Sets the mute, reads it back, and sets it again if it differs. */
function keepMute(video: HTMLMediaElement) {
  const { muted } = useUi.getState();
  video.muted = muted;
  if (video.muted !== muted) video.muted = muted;
}

/** Applies them to the player `get` returns, now and on every change. Returns what stops it. */
export function followVolume(get: () => HTMLMediaElement | null): () => void {
  const apply = () => {
    const video = get();
    if (video) applyVolume(video);
  };
  apply();
  return useUi.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.muted !== prev.muted) apply();
  });
}
