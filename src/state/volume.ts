import { useUi } from "./ui";

/** The videos whose events are listened to. */
const watched = new WeakSet<HTMLVideoElement>();
/** The videos that are quiet whatever is stored. */
const silenced = new WeakSet<HTMLVideoElement>();

/** Squared: a linear slider spends most of its travel on barely audible changes. */
const loudness = (volume: number) => Math.min(1, Math.max(0, volume)) ** 2;

/**
 * Gives `video` the stored volume and mute, which both players share, and keeps the stored mute on
 * it: on Linux the webview can lose a mute set while paused.
 */
export function applyVolume(video: HTMLVideoElement) {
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

function set(video: HTMLVideoElement) {
  video.volume = silenced.has(video) ? 0 : loudness(useUi.getState().volume);
  keepMute(video);
}

/** Keeps `video` quiet while something else plays its sound, or gives it back the stored volume and mute. */
export function silenceVideo(video: HTMLVideoElement, silent: boolean) {
  if (silent === silenced.has(video)) return;
  if (silent) silenced.add(video);
  else silenced.delete(video);
  set(video);
}

/** Tells `apply` how loud a sound that isn't a video's should be, 0 while muted, now and on every change. Returns what stops it. */
export function followLevel(apply: (level: number) => void): () => void {
  const tell = ({ volume, muted }: { volume: number; muted: boolean }) => apply(muted ? 0 : loudness(volume));
  tell(useUi.getState());
  return useUi.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.muted !== prev.muted) tell(s);
  });
}

/** Sets the mute, reads it back, and sets it again if it differs. */
function keepMute(video: HTMLVideoElement) {
  const muted = silenced.has(video) || useUi.getState().muted;
  video.muted = muted;
  if (video.muted !== muted) video.muted = muted;
}

/** Applies them to the video `get` returns, now and on every change. Returns what stops it. */
export function followVolume(get: () => HTMLVideoElement | null): () => void {
  const apply = () => {
    const video = get();
    if (video) applyVolume(video);
  };
  apply();
  return useUi.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.muted !== prev.muted) apply();
  });
}
