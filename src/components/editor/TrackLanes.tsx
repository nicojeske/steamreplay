import type { ChunkInventory, Spike } from "../../bindings";
import { spanOf, type LaneView } from "../../lib/laneGeometry";
import { laneTints } from "../../lib/momentMarks";
import { goneSince, isThin, trackBoost, type TrackWave, type TrackWaves } from "../../lib/trackLanes";
import { trackGain, TRACKS, type TrackKey } from "../../lib/tracks";
import type { ClippedMoments } from "../../state/clippedMoments";
import { useTrackVolumes } from "../../state/trackVolumes";
import { Track, type TrackEye } from "../tracks/Track";
import { Wave } from "../tracks/Wave";
import { LoadFailedLine } from "../ui/states";
import { useMomentTints } from "./useMomentTints";

/** What the thin line of a Track says. `noMix`: the Mix wasn't analysed, so the Tracks aren't read. */
function noteOf(wave: TrackWave, noMix: boolean): string {
  if (wave.kind === "ready") return "silent";
  const retried = wave.kind === "reading" && wave.retried;
  return noMix && !retried ? "not read" : "reading…";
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
  /** The moments of the Moments row. */
  moments: { spikes: Spike[]; clipped: ClippedMoments; finding: boolean; laughs: boolean };
};

/**
 * The four Tracks of a Nightcap Recording as lanes of the timeline, each with its own waveform: on its own
 * scale, as high as its volume says, and on Mic and Voice pink where a laugh is.
 */
export function TrackLanes({ waves, noMix, chunks, segS, heights, eye, view, width, moments: { spikes, clipped, finding, laughs } }: Props) {
  const volumes = useTrackVolumes((s) => s.volumes);
  const { tints } = useMomentTints(spikes, clipped, finding, spanOf(view));
  return TRACKS.map(({ key, name }, i) => {
    const wave = waves[key];
    const volume = volumes[key];
    const laneEye = eye(key);
    return (
      <Track
        key={key}
        eye={laneEye}
        name={name}
        percent={volume < 100 && !laneEye.hidden ? volume : undefined}
        height={heights[i]}
        empty={isThin(wave)}
        note={noteOf(wave, noMix)}
        className={volume === 0 ? "is-off" : ""}
      >
        {wave.kind === "ready" && width > 0 && (
          <Wave
            tiles={wave.tiles}
            view={view}
            width={width}
            height={heights[i] - 1}
            boost={trackBoost(wave.tiles.meta)}
            gain={trackGain(volume)}
            tints={laneTints(key, laughs, tints)}
            tilesFromS={goneSince(wave.tiles.meta, chunks, segS)}
          />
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
