import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, Eye, EyeOff } from "lucide-react";
import { IconButton } from "../ui/Button";

/** The height of a hidden or empty track, px. */
export const THIN_H = 18;

/** Whether a track is hidden, and hides or shows it. */
export type TrackEye = { hidden: boolean; onToggle: () => void };

type HeaderProps = {
  name: string;
  count?: number;
  /** How loud it is set, in %. */
  percent?: number;
  /** What the track shows and what a click on it does: the name's tooltip. */
  hint?: string;
  /** Without it there is no eye. */
  eye?: TrackEye;
  /** ‹ and › go to the previous and next item, such as "marker". They show under the pointer. */
  steps?: { item: string; go: (dir: 1 | -1) => void };
  /** Instead of name and count. */
  children?: ReactNode;
};

/** The cell at the left of a track: eye, name, count, ‹ ›. As wide as its `TrackFrame` says. */
export function TrackHeader({ name, count, percent, hint, eye, steps, children }: HeaderProps) {
  return (
    <div className="track-head">
      {eye && (
        <IconButton
          label={`${eye.hidden ? "Show" : "Hide"} ${name}`}
          icon={eye.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
          tooltipSide="right"
          onClick={eye.onToggle}
        />
      )}
      {children ?? (
        <>
          <span className="track-name truncate" title={hint}>
            {name}
          </span>
          {count !== undefined && <span className="track-count num">{count}</span>}
          {percent !== undefined && <span className="track-percent num">{percent} %</span>}
        </>
      )}
      {steps && (
        <span className="track-steps">
          <IconButton label={`Previous ${steps.item}`} icon={<ChevronLeft size={14} />} onClick={() => steps.go(-1)} />
          <IconButton label={`Next ${steps.item}`} icon={<ChevronRight size={14} />} onClick={() => steps.go(1)} />
        </span>
      )}
    </div>
  );
}

type Props = HeaderProps & {
  /** In px, with the line below. */
  height: number;
  /** Takes the room that is left; `height` is the least then. */
  grow?: boolean;
  /** Nothing on it: a thin line with its name, like a hidden one, until it holds something. */
  empty?: boolean;
  /** Why it is empty, on its thin line. A hidden track doesn't say it. */
  note?: string;
  className?: string;
  /** Its header's contents instead of name and count. */
  header?: ReactNode;
  /** What lies on the track, placed in px from its left edge. Not rendered while the track is a thin line. */
  children: ReactNode;
};

/** A named track of a `TrackFrame`: its header, and the lane beside it. */
export function Track({ height, grow = false, empty = false, note, className = "", header, children, eye, steps, ...head }: Props) {
  const hidden = eye?.hidden === true;
  const thin = empty || hidden;
  return (
    <div
      className={`track ${thin ? "is-thin" : grow ? "is-growing" : ""} ${className}`}
      role="group"
      aria-label={head.name}
      style={{ height: thin ? THIN_H : height }}
    >
      <TrackHeader {...head} eye={eye} steps={thin ? undefined : steps}>
        {header}
      </TrackHeader>
      <div className="track-lane">{thin ? !hidden && note && <span className="track-note">{note}</span> : children}</div>
    </div>
  );
}
