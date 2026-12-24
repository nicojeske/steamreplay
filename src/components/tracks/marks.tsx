// What every timeline draws besides its own items: the ruler's ticks and the playhead.

import { formatTimecode } from "../../lib/format";
import { spanOf, ticksBetween, tickStep, timeToPx, type LaneView } from "../../lib/laneGeometry";

/** Least room between ruler labels, px. */
const MIN_TICK_PX = 90;

/** The ruler's ticks with their times. */
export function Ticks({ view, width, duration }: { view: LaneView; width: number; duration: number }) {
  const step = tickStep(width / spanOf(view), MIN_TICK_PX);
  return ticksBetween(view.start, view.end, step, duration).map((t) => (
    <span key={t} className="track-tick num" style={{ left: Math.round(timeToPx(view, width, t)) }}>
      {formatTimecode(t, step < 1 ? 1 : 0)}
    </span>
  ));
}

/** The playhead's line at `x` px, with a grip at the top in a frame's `over`; nothing out of sight. */
export function PlayheadLine({ x, width }: { x: number; width: number }) {
  return x < 0 || x > width ? null : <div className="track-playhead" style={{ left: Math.round(x) }} />;
}
