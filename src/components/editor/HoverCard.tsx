import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatTimecode } from "../../lib/format";
import { useHoverFrame } from "../../lib/hoverFrames";
import { setTimelineHover, useTimelineHover } from "./timelineHover";

/** Between the pointer and the card, and between the card and the window's edge, px. */
const POINTER_GAP = 14;
const EDGE_GAP = 4;

/**
 * The card at the pointer over the timeline: the frame and the time there, and the `data-tip` of
 * what lies under it. The tip's first line stands beside the time, the others below.
 */
export function HoverCard({ id, segS }: { id: string; segS: number }) {
  const hover = useTimelineHover((s) => (s.covered ? null : s.hover));
  const frame = useHoverFrame(id, hover?.t ?? null, segS);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => () => setTimelineHover(null), []);

  /** Above the pointer and centred on it, inside the window; below it where there is no room. */
  const place = () => {
    const card = ref.current;
    if (!card || !hover) return;
    const { offsetWidth: w, offsetHeight: h } = card;
    const above = hover.y - h - POINTER_GAP;
    card.style.left = `${Math.max(EDGE_GAP, Math.min(hover.x - w / 2, window.innerWidth - w - EDGE_GAP))}px`;
    card.style.top = `${above >= EDGE_GAP ? above : hover.y + POINTER_GAP}px`;
  };
  useLayoutEffect(place);

  if (!hover) return null;
  const [text, ...more] = hover.tip?.split("\n") ?? [];
  // On the body: the panel would cut it off.
  return createPortal(
    <div className="timeline-frame" ref={ref}>
      {frame && <img src={frame.src} alt="" className={frame.exact ? undefined : "stale"} onLoad={place} />}
      <div className="timeline-frame-text">
        <span className="num">{formatTimecode(hover.t, 1)}</span>
        {text && <span className="truncate">{text}</span>}
      </div>
      {more.length > 0 && <div className="timeline-frame-more">{more.join("\n")}</div>}
    </div>,
    document.body,
  );
}
