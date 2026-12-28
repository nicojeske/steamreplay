// The lanes of a Nightcap Recording's Tracks on the timeline.

import type { WaveformMeta } from "../bindings";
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

/** The most a quiet Track is drawn larger than on the Mix's scale, so that noise doesn't look like speech. To be checked with real speech. */
const MAX_BOOST_DB = 24;

/** How much larger than on the Mix's scale a Track's lane is drawn: its reference level reaches the edge. */
export const trackBoost = ({ referenceLevel }: Pick<WaveformMeta, "referenceLevel">) =>
  referenceLevel > 0 ? Math.min(Math.max(1, 1 / referenceLevel), 10 ** (MAX_BOOST_DB / 20)) : 1;

/** Whether a Track has a lane with its waveform. Else it is a thin line that says why. */
export const hasSound = (wave: TrackWave) => wave.kind === "ready" && !isSilent(wave.tiles.meta);
