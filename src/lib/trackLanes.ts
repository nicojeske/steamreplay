// The lanes of a Nightcap Recording's Tracks on the timeline.

import type { ChunkInventory, WaveformMeta } from "../bindings";
import { blocksHeight, highlightRows } from "./blockLayout";
import type { TrackKey } from "./tracks";
import { isSilent, type WaveformTiles } from "./waveform";

/** How far the waveform of one Track is. */
export type TrackWave =
  /** Being read, or waiting for its turn. `retried`: read on its own, whatever the Mix does. */
  | { kind: "reading"; retried?: boolean }
  /** Of all the footage there was when it was read. */
  | { kind: "ready"; tiles: WaveformTiles }
  /** `retry` reads this Track again. */
  | { kind: "failed"; message: string; retry: () => void };

export type TrackWaves = Record<TrackKey, TrackWave>;

/** A lane with sound, with the line below, px. */
export const TRACK_LANE_H = 28;

/** The most a quiet Track is drawn larger than on the Mix's scale, so that noise doesn't look like speech. To be checked with real speech. */
const MAX_BOOST_DB = 24;

/** How much larger than on the Mix's scale a Track's lane is drawn: its reference level reaches the edge. */
export const trackBoost = ({ referenceLevel }: Pick<WaveformMeta, "referenceLevel">) =>
  referenceLevel > 0 ? Math.min(Math.max(1, 1 / referenceLevel), 10 ** (MAX_BOOST_DB / 20)) : 1;

/** Whether a Track has a lane with its waveform. */
export const hasSound = (wave: TrackWave) => wave.kind === "ready" && !isSilent(wave.tiles.meta);

/** Whether a Track is only a thin line that says why. One that couldn't be read is as high as a lane. */
export const isThin = (wave: TrackWave) => wave.kind !== "failed" && !hasSound(wave);

/**
 * How much of a waveform's start is gone from the open Recording, whose chunks are `chunks`, in s: it was made
 * before that was trimmed. Negative if it is the newer one: it was made after footage went that the open Recording still has.
 */
export const goneSince = ({ firstChunk }: Pick<WaveformMeta, "firstChunk">, { first }: Pick<ChunkInventory, "first">, segS: number) => (first - firstChunk) * segS;

/** A row of the timeline below the highlights: at least `least` px with its line, and more if it `grows`. */
export type SharedRow = { least: number; grows: boolean };

/**
 * How high the timeline's rows are in `room` px. The highlights get as many rows of blocks as fit beside everything
 * else at its least, one at the least; `highlights` is their number, `null` if their track is a thin line. What is
 * then left goes to the rows that grow, in proportion to their least heights, and what can't be split to the first
 * of them. `fixed` is the height of everything that is not among `rows`, a thin highlights track included.
 */
export function timelineHeights(room: number, highlights: number | null, rows: readonly SharedRow[], fixed: number) {
  const others = rows.reduce((sum, row) => sum + row.least, fixed);
  // Less the highlights track's line below.
  const blockRows = highlightRows(room - others - 1, highlights ?? 0);
  const spare = Math.max(0, room - others - (highlights === null ? 0 : blocksHeight(blockRows) + 1));
  const growing = rows.reduce((sum, row) => sum + (row.grows ? row.least : 0), 0);
  const shares = rows.map((row) => (row.grows ? Math.floor((spare * row.least) / growing) : 0));
  const first = rows.findIndex((row) => row.grows);
  if (first >= 0) shares[first] += spare - shares.reduce((sum, share) => sum + share, 0);
  return { highlightRows: blockRows, heights: rows.map((row, i) => row.least + shares[i]) };
}
