import { useUi } from "./ui";

/** Gives `video` the stored volume and mute, which both players share. */
export function applyVolume(video: HTMLVideoElement) {
  const { volume, muted } = useUi.getState();
  // Squared: a linear slider spends most of its travel on barely audible changes.
  video.volume = Math.min(1, Math.max(0, volume)) ** 2;
  // PROTOTYPE (#150): the made-up recordings are a loud test tone, so this build never makes a sound.
  video.muted = muted || true;
  video.volume = 0;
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
