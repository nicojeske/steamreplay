// The lanes of a Nightcap Recording's Tracks on the timeline.

import type { TrackKey } from "./tracks";
import { isSilent, type WaveformTiles } from "./waveform";

/** How far the waveform of one Track is. */
export type TrackWave =
  /** Being read, or waiting for its turn. */
  | { kind: "reading" }
  /** Of all the footage there was when it was read. */
  | { kind: "ready"; tiles: WaveformTiles }
  | { kind: "failed"; message: string };

export type TrackWaves = Record<TrackKey, TrackWave>;

/** A lane with sound, with the line below, px. */
export const TRACK_LANE_H = 28;

/** Whether a Track has a lane with its waveform. Else it is a thin line that says why. */
export const hasSound = (wave: TrackWave) => wave.kind === "ready" && !isSilent(wave.tiles.meta);
