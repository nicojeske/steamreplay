import type { LaneView } from "../../lib/laneGeometry";
import { hasSound, type TrackWave, type TrackWaves } from "../../lib/trackLanes";
import { TRACKS, type TrackKey } from "../../lib/tracks";
import { Track, type TrackEye } from "../tracks/Track";
import { Wave } from "../tracks/Wave";

/** What the thin line of a Track without a waveform says. `noMix`: the Mix wasn't analysed, so the Tracks aren't read. */
function noteOf(wave: TrackWave, noMix: boolean): string {
  if (wave.kind === "ready") return "silent";
  if (wave.kind === "failed") return "could not be read";
  return noMix ? "not read" : "reading…";
}

type Props = {
  waves: TrackWaves;
  noMix: boolean;
  /** Of each lane in the order of `TRACKS`, px with the line below. */
  heights: readonly number[];
  eye: (track: TrackKey) => TrackEye;
  view: LaneView;
  /** 0 until it is known. */
  width: number;
};

/** The four Tracks of a Nightcap Recording as lanes of the timeline, each with its own waveform on the Mix's scale. */
export function TrackLanes({ waves, noMix, heights, eye, view, width }: Props) {
  return TRACKS.map(({ key, name }, i) => {
    const wave = waves[key];
    return (
      <Track key={key} eye={eye(key)} name={name} height={heights[i]} empty={!hasSound(wave)} note={noteOf(wave, noMix)}>
        {wave.kind === "ready" && width > 0 && <Wave tiles={wave.tiles} view={view} width={width} height={heights[i] - 1} />}
      </Track>
    );
  });
}
