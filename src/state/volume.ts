import { useUi } from "./ui";

/** The players whose events are listened to. */
const watched = new WeakSet<HTMLMediaElement>();
/** How much of the stored volume a player gets, where that isn't all of it. */
const shares = new WeakMap<HTMLMediaElement, number>();

/** Gives `player` only `share` (0 to 1) of the stored volume, from now on; at 0 it is muted as well. */
export function setVolumeShare(player: HTMLMediaElement, share: number) {
  shares.set(player, share);
  applyVolume(player);
}

const shareOf = (player: HTMLMediaElement) => shares.get(player) ?? 1;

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
    // The video reporting an old value. Of the volume only an old silence is put right: one it merely rounds would
    // be set and reported for ever.
    player.addEventListener("volumechange", () => {
      if (player.volume === 0 && wantedVolume(player) > 0) player.volume = wantedVolume(player);
      keepMute(player);
    });
  }
  set(player);
}

/** Squared: a linear slider spends most of its travel on barely audible changes. */
const wantedVolume = (player: HTMLMediaElement) => Math.min(1, Math.max(0, useUi.getState().volume)) ** 2 * shareOf(player);

function set(player: HTMLMediaElement) {
  player.volume = wantedVolume(player);
  keepMute(player);
}

/** Sets the mute, reads it back, and sets it again if it differs. */
function keepMute(player: HTMLMediaElement) {
  const muted = useUi.getState().muted || shareOf(player) === 0;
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
