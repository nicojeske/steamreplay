import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { BLOCK_H, BLOCK_ROW_H, BLOCK_TOP, segmentAt, type PlacedBlock } from "../../lib/blockLayout";

type Props = {
  block: PlacedBlock;
  className: string;
  style?: CSSProperties;
  /** For the hover card; see `useTimelineGestures`. */
  tip: string;
  label: string;
  selected?: boolean;
  /** While it is being made: its segments are filled up to here, px from the lane's left edge. */
  filledTo?: number;
  /** Before the title, and in the block when only an icon fits; `mark` comes after it, with the title only. */
  icon?: ReactNode;
  mark?: ReactNode;
  title: string;
  /** Clicked, or Enter pressed: `segment` is the one under the pointer. */
  onPick: (segment: number | null, e: MouseEvent<HTMLButtonElement>) => void;
};

/** A highlight or an export on its track: its segments joined by a line, and its title. */
export function Block({ block, className, style, tip, label, selected = false, filledTo, icon, mark, title, onPick }: Props) {
  const { x, w, row, boxes, z } = block;
  const last = boxes[boxes.length - 1];
  return (
    <button
      type="button"
      data-row
      className={`block ${className} ${block.title?.place === "frame" ? "is-framed" : ""} ${selected ? "is-selected" : ""}`}
      style={{ ...style, left: x, width: w, top: BLOCK_TOP + row * BLOCK_ROW_H, height: BLOCK_H, zIndex: z }}
      data-tip={tip}
      aria-label={label}
      aria-current={selected || undefined}
      onClick={(e) => {
        e.preventDefault();
        const lane = e.currentTarget.getBoundingClientRect().left - x;
        onPick(e.detail === 0 ? null : segmentAt(boxes, e.clientX - lane), e);
      }}
    >
      {boxes.length > 1 && <span className="block-link" style={{ left: boxes[0].x - x, width: last.x + last.w - boxes[0].x }} />}
      {boxes.map((b) => (
        <span key={b.segment} className="block-segment" style={{ left: b.x - x, width: b.w }}>
          {filledTo !== undefined && <span className="block-fill" style={{ width: Math.max(0, Math.min(b.w, filledTo - b.x)) }} />}
        </span>
      ))}
      {block.title && (
        <span className={`block-title is-${block.title.place}`} style={{ left: block.title.x - x, width: block.title.w }}>
          {icon}
          {block.title.place !== "icon" && (
            <>
              {mark}
              <span className="truncate">{title}</span>
            </>
          )}
        </span>
      )}
    </button>
  );
}
