// The lanes of a Nightcap Recording's Tracks on the timeline.

import type { ChunkInventory, WaveformMeta } from "../bindings";
import type { TrackKey } from "./tracks";
import { isSilent, type WaveformTiles } from "./waveform";

/** How far the waveform of one Track is. */
export type TrackWave =
  /** Being read, or waiting for its turn. */
  | { kind: "reading" }
  /** Of all the footage there was when it was read. */
  | { kind: "ready"; tiles: WaveformTiles }
  /** `retry` reads this Track again. */
  | { kind: "failed"; message: string; retry: () => void };

export type TrackWaves = Record<TrackKey, TrackWave>;

/** A lane with sound, with the line below, px. */
export const TRACK_LANE_H = 28;

/** Whether a Track has a lane with its waveform. */
export const hasSound = (wave: TrackWave) => wave.kind === "ready" && !isSilent(wave.tiles.meta);

/** Whether a Track is only a thin line that says why. One that couldn't be read is as high as a lane. */
export const isThin = (wave: TrackWave) => wave.kind !== "failed" && !hasSound(wave);

/**
 * How much of a waveform's start is gone from the open Recording, whose chunks are `chunks`, in s: it was made
 * before that was trimmed. Negative if it is the newer one: it was made after footage went that the open Recording still has.
 */
export const goneSince = ({ firstChunk }: WaveformMeta, { first }: Pick<ChunkInventory, "first">, segS: number) => (first - firstChunk) * segS;
