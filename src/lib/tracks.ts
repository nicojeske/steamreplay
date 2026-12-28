// The Tracks of a Nightcap Recording and their volumes.

import type { TrackVolumes } from "../bindings";

export type TrackKey = keyof TrackVolumes;

/** The streams of the Tracks; stream 1 is the Mix. The numbers are those of `core/src/tracks.rs`. */
export type TrackStream = 2 | 3 | 4 | 5;

/** In stream order; the names are Nightcap's. */
export const TRACKS: readonly { key: TrackKey; stream: TrackStream; name: string }[] = [
  { key: "game", stream: 2, name: "Game" },
  { key: "mic", stream: 3, name: "Mic" },
  { key: "voice", stream: 4, name: "Voice" },
  { key: "other", stream: 5, name: "Other" },
];

/** Each Track as it was recorded; together they are the Mix. */
export const FULL_VOLUMES: TrackVolumes = { game: 100, mic: 100, voice: 100, other: 100 };

export const sameVolumes = (a: TrackVolumes, b: TrackVolumes) => TRACKS.every(({ key }) => a[key] === b[key]);

export const isMix = (v: TrackVolumes) => sameVolumes(v, FULL_VOLUMES);

/** What a Track's samples are multiplied by at `percent`: squared, as the main volume is. Exports use the same (`gain` in `core/src/tracks.rs`). */
export const trackGain = (percent: number) => (percent / 100) ** 2;
