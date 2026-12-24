import { useRef, type PointerEvent, type ReactNode } from "react";
import { spanOf, type LaneView } from "../../lib/laneGeometry";

/** Height of the strip's contents, px. */
export const STRIP_H = 24;
/** The pointer must travel this far, in px, before a press is no click any more. */
const DRAG_PX = 3;

type Props = {
  label: string;
  /** 0: not known, and the strip is blank. */
  duration: number;
  view: LaneView;
  /** As in `TrackFrame`. */
  width: number;
  /** Grabbed or dragged by hand: show this view, which may reach past the ends. */
  onPan: (view: LaneView) => void;
  /** Pressed and released at `t` without a drag. */
  onClick?: (t: number) => void;
  /** The time under the pointer; `null` once it left or drags. */
  onHover?: (at: { clientX: number; clientY: number; t: number } | null) => void;
  /** Drawn over the full width, which stands for all of `duration`. */
  children: ReactNode;
};

/** All of a recording or clip as a strip, with a window over the visible part: a drag pans the view, a click beside the window centres it there. */
export function TrackStrip({ label, duration, view, width, onPan, onClick, onHover, children }: Props) {
  /** From the view's start to where it was grabbed, in seconds. */
  const grab = useRef<number | null>(null);
  /** Where the pointer went down, until it travels: a click then. */
  const pressed = useRef<{ x: number; t: number } | null>(null);
  const toX = (t: number) => (t / duration) * width;
  const timeAt = (e: PointerEvent<HTMLDivElement>) =>
    ((e.clientX - e.currentTarget.getBoundingClientRect().left) / Math.max(1, width)) * duration;
  const pan = (e: PointerEvent<HTMLDivElement>, offset: number) => {
    const start = timeAt(e) - offset;
    onPan({ start, end: start + spanOf(view) });
  };
  const end = () => {
    grab.current = null;
    pressed.current = null;
  };
  return (
    <div className="track-strip" role="group" aria-label={label}>
      <div className="track-head">
        <span className="track-name truncate">{label}</span>
      </div>
      <div
        className="track-lane"
        style={{ height: STRIP_H }}
        onPointerDown={(e) => {
          if (e.button !== 0 || duration <= 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const t = timeAt(e);
          pressed.current = { x: e.clientX, t };
          grab.current = t < view.start || t > view.end ? spanOf(view) / 2 : t - view.start;
          onHover?.(null);
          pan(e, grab.current);
        }}
        onPointerMove={(e) => {
          if (pressed.current && Math.abs(e.clientX - pressed.current.x) > DRAG_PX) pressed.current = null;
          if (grab.current !== null) pan(e, grab.current);
          else onHover?.({ clientX: e.clientX, clientY: e.clientY, t: timeAt(e) });
        }}
        onPointerUp={() => {
          if (pressed.current) onClick?.(pressed.current.t);
          end();
        }}
        onPointerCancel={end}
        onPointerLeave={() => onHover?.(null)}
      >
        {children}
        {duration > 0 && <div className="track-window" style={{ left: toX(view.start), width: Math.max(4, toX(view.end) - toX(view.start)) }} />}
      </div>
    </div>
  );
}
