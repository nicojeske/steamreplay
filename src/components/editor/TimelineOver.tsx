import type { Gap } from "../../bindings";
import { segmentBoxes, timeToPx, type LaneView } from "../../lib/laneGeometry";
import { useSelectionSegments } from "../../state/cutting";
import { useView } from "../../state/view";
import { PlayheadLine } from "../tracks/marks";

type Props = { view: LaneView; width: number; gaps: readonly Gap[] };

/** What runs through all tracks: gaps in the recording, the selection without what is cut out of it, a half-made cut, the playhead. */
export function TimelineOver({ view, width, gaps }: Props) {
  const segments = useSelectionSegments();
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  const toX = (t: number) => timeToPx(view, width, t);
  return (
    <>
      {gaps.map((g) => (
        <div key={g.startS} className="timeline-gap" style={{ left: toX(g.startS), width: Math.max(1, toX(g.endS) - toX(g.startS)) }} />
      ))}
      {segments && segmentBoxes(segments, toX, 1).map(({ x, w }, i) => <div key={i} className="timeline-selection" style={{ left: x, width: w }} />)}
      {inS !== null && outS !== null && [inS, outS].map((t, i) => <div key={i} className="timeline-edge" style={{ left: Math.round(toX(t)) }} />)}
      <HalfCut toX={toX} />
      <Playhead toX={toX} width={width} />
    </>
  );
}

/** From the marked end of a cut to the playhead. */
function HalfCut({ toX }: { toX: (t: number) => number }) {
  const from = useView((s) => s.cutFromS);
  const playhead = useView((s) => (s.cutFromS === null ? 0 : s.playheadS));
  if (from === null) return null;
  const x = toX(from);
  const to = toX(playhead);
  return (
    <>
      <div className="timeline-cut" style={{ left: Math.min(x, to), width: Math.abs(to - x) }} />
      <div className="timeline-cut-mark" style={{ left: Math.round(x) }} />
    </>
  );
}

/** The playhead by itself, as it moves 30 times a second. `toX` places a time. */
export function Playhead({ toX, width }: { toX: (t: number) => number; width: number }) {
  const t = useView((s) => s.playheadS);
  return <PlayheadLine x={toX(t)} width={width} />;
}
