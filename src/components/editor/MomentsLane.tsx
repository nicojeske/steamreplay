import { useLayoutEffect, useRef, useState } from "react";
import type { Spike } from "../../bindings";
import { clippedText } from "../../lib/clipped";
import { formatTimecode } from "../../lib/format";
import { spanOf, timeToPx, type LaneView } from "../../lib/laneGeometry";
import { numbers } from "../../lib/momentMarks";
import type { WaveformTiles } from "../../lib/waveform";
import type { ClippedMoments } from "../../state/clippedMoments";
import { selectMoment, zoomToRange } from "../../state/view";
import { Wave } from "../tracks/Wave";
import { useMomentTints } from "./useMomentTints";

/** A moment is found by the pointer at least this wide. */
const MIN_HOVER_PX = 5;

type Props = {
  tiles: WaveformTiles;
  /** The best first. */
  spikes: Spike[];
  /** Which of `spikes` are clipped, and by what. */
  clipped: ClippedMoments;
  /** Laughs are still being found. */
  finding: boolean;
  view: LaneView;
  width: number;
  /** How much of the waveform's start was trimmed since it was made, s. */
  goneS: number;
};

/** The waveform, pink where a moment is, with the moments' ranks. A double-click on a moment selects it and zooms to it. */
export function MomentsLane({ tiles, spikes, clipped, finding, view, width, goneS }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setHeight(Math.floor(entry.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { selected, shown, tints } = useMomentTints(spikes, clipped, finding, spanOf(view));

  const toX = (t: number) => timeToPx(view, width, t);
  return (
    <div className="moments-lane" ref={ref}>
      {shown.map((i) => {
        const s = spikes[i];
        const x = toX(s.startS);
        const w = Math.max(MIN_HOVER_PX, toX(s.endS) - x);
        if (x + w < 0 || x > width) return null;
        const names = clipped[i];
        const tip = `#${i + 1} · ${formatTimecode(s.startS)} · ${(s.endS - s.startS).toFixed(1)} s · score ${s.score.toFixed(1)}`;
        return (
          <div
            key={i}
            className={`moment-band ${i === selected ? "is-selected" : ""}`}
            style={{ left: x, width: w }}
            data-tip={names ? `${tip}\n${clippedText(names)}` : tip}
            onDoubleClick={() => {
              selectMoment(i);
              zoomToRange(s.startS, s.endS);
            }}
          />
        );
      })}
      <Wave tiles={tiles} view={view} width={width} height={height} tints={tints} tilesFromS={goneS} />
      {numbers(spikes, shown, { view, width, clipped, selected }).map(({ index, x, label }) => (
        <span key={index} className="moment-number num" style={{ left: x }}>
          {label}
        </span>
      ))}
    </div>
  );
}
