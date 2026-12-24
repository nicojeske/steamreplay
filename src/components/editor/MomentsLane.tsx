import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Spike } from "../../bindings";
import { clippedText } from "../../lib/clipped";
import { formatTimecode } from "../../lib/format";
import { spanOf, timeToPx, type LaneView } from "../../lib/laneGeometry";
import { coloured, numbers } from "../../lib/momentMarks";
import type { WaveformTiles } from "../../lib/waveform";
import type { ClippedMoments } from "../../state/clippedMoments";
import { selectMoment, useView, zoomToRange } from "../../state/view";
import { Wave, type WaveTint } from "../tracks/Wave";

/** How strong a moment's pink is. The selected one also has a ground of its own (timeline.css). */
const PLAIN = { outer: 0.55, inner: 1 };
const CLIPPED = { outer: 0.25, inner: 0.45 };
const SELECTED = { outer: 1, inner: 1 };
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
};

/** The waveform, pink where a moment is, with the moments' ranks. A double-click on a moment selects it and zooms to it. */
export function MomentsLane({ tiles, spikes, clipped, finding, view, width }: Props) {
  const selected = useView((s) => s.selectedSpike);
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setHeight(Math.floor(entry.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const spanS = spanOf(view);
  const shown = useMemo(() => coloured(spikes.length, { finding, spanS, selected }), [spikes, finding, spanS, selected]);
  const tints = useMemo(() => {
    const tint = (i: number): WaveTint => {
      const strength = i === selected ? SELECTED : clipped[i] ? CLIPPED : PLAIN;
      return { startS: spikes[i].startS, endS: spikes[i].endS, ...strength };
    };
    // The stronger ones last, so that they show where two overlap.
    return shown.map(tint).sort((a, b) => a.outer - b.outer);
  }, [spikes, clipped, shown, selected]);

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
      <Wave tiles={tiles} view={view} width={width} height={height} tints={tints} />
      {numbers(spikes, shown, { view, width, clipped, selected }).map(({ index, x, label }) => (
        <span key={index} className="moment-number num" style={{ left: x }}>
          {label}
        </span>
      ))}
    </div>
  );
}
