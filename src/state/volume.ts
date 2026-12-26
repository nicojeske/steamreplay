import { useUi } from "./ui";

/** The players whose events are listened to. */
const watched = new WeakSet<HTMLMediaElement>();

/**
 * Gives `player`, a video or the sound of the clip editor's loop, the stored volume and mute, which all players share, and keeps the stored mute on
 * it: on Linux the webview can lose a mute set while paused.
 */
export function applyVolume(player: HTMLMediaElement) {
  if (!watched.has(player)) {
    watched.add(player);
    // Playback starting: both once more.
    player.addEventListener("play", () => set(player));
    player.addEventListener("playing", () => set(player));
    // The video reporting an old value. Mute only: a volume it rounds would be set and reported for ever.
    player.addEventListener("volumechange", () => keepMute(player));
  }
  set(player);
}

function set(player: HTMLMediaElement) {
  const { volume } = useUi.getState();
  // Squared: a linear slider spends most of its travel on barely audible changes.
  player.volume = Math.min(1, Math.max(0, volume)) ** 2;
  keepMute(player);
}

/** Sets the mute, reads it back, and sets it again if it differs. */
function keepMute(player: HTMLMediaElement) {
  const { muted } = useUi.getState();
  player.muted = muted;
  if (player.muted !== muted) player.muted = muted;
}

/** Applies them to the player `get` returns, now and on every change. Returns what stops it. */
export function followVolume(get: () => HTMLMediaElement | null): () => void {
  const apply = () => {
    const player = get();
    if (player) applyVolume(player);
  };
  apply();
  return useUi.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.muted !== prev.muted) apply();
  });
}
