import type { ChunkInventory } from "../../bindings";
import type { LaneView } from "../../lib/laneGeometry";
import { goneSince, isThin, type TrackWave, type TrackWaves } from "../../lib/trackLanes";
import { TRACKS, type TrackKey } from "../../lib/tracks";
import { Track, type TrackEye } from "../tracks/Track";
import { Wave } from "../tracks/Wave";
import { LoadFailedLine } from "../ui/states";

/** What the thin line of a Track says. `noMix`: the Mix wasn't analysed, so the Tracks aren't read. */
function noteOf(wave: TrackWave, noMix: boolean): string {
  if (wave.kind === "ready") return "silent";
  return noMix ? "not read" : "reading…";
}

type Props = {
  waves: TrackWaves;
  noMix: boolean;
  /** Of the open Recording, and their length. */
  chunks: Pick<ChunkInventory, "first">;
  segS: number;
  /** Of each lane in the order of `TRACKS`, px with the line below. */
  heights: readonly number[];
  eye: (track: TrackKey) => TrackEye;
  view: LaneView;
  /** 0 until it is known. */
  width: number;
};

/** The four Tracks of a Nightcap Recording as lanes of the timeline, each with its own waveform on the Mix's scale. */
export function TrackLanes({ waves, noMix, chunks, segS, heights, eye, view, width }: Props) {
  return TRACKS.map(({ key, name }, i) => {
    const wave = waves[key];
    return (
      <Track key={key} eye={eye(key)} name={name} height={heights[i]} empty={isThin(wave)} note={noteOf(wave, noMix)}>
        {wave.kind === "ready" && width > 0 && (
          <Wave tiles={wave.tiles} view={view} width={width} height={heights[i] - 1} tilesFromS={goneSince(wave.tiles.meta, chunks, segS)} />
        )}
        {wave.kind === "failed" && (
          <LoadFailedLine
            className="is-compact"
            title={`${name} could not be read`}
            message={wave.message}
            onRetry={(e) => {
              // Not a click on the lane, which seeks.
              e.preventDefault();
              wave.retry();
            }}
          />
        )}
      </Track>
    );
  });
}
