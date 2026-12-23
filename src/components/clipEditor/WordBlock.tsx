import { memo, type CSSProperties } from "react";
import { RETIME } from "../../lib/correctionModel";

/** A block sits this far in from its row's top and bottom, px. */
export const BLOCK_INSET = 5;
/** The widest an edge handle gets, px; a narrow block's handles share a third of it each. */
const HANDLE_PX = 6;
/** A block at least this wide shows its text; a narrower one has a tooltip. */
const TEXT_MIN_PX = 28;

type Props = {
  id: string;
  text: string;
  start: number;
  end: number;
  /** Where the block goes in the track: `left` and `width` in % of it, `top` and `height` in px. */
  left: number;
  width: number;
  top: number;
  height: number;
  /** The block's width on screen, px (the zoom): decides text or tooltip and the handles' width. */
  px: number;
  color: string;
  unsure: boolean;
  added: boolean;
  selected: boolean;
  current: boolean;
  /** Its edge is being dragged: shows the live times instead of the text. */
  retiming: boolean;
  /** Being dragged with its body: drawn above the others. */
  moving: boolean;
  /** Being dragged where there is no room for it: outlined red, and the drop changes nothing. */
  blocked: boolean;
};

/**
 * One word in its Speaker's row of the Speakers lane. Marks: `added` (typed, not placed yet) is
 * dashed, unsure has an amber underline, a current word (being spoken) glows, a selected one is
 * outlined, one dragged where there is no room is outlined red. The pointer handling is the lane's: the block carries `data-word`, its edge handles
 * `data-handle` (a `RETIME` edge) as well.
 */
export const WordBlock = memo(function WordBlock(p: Props) {
  const hw = Math.min(HANDLE_PX, p.px / 3);
  const tip = `${p.text} (${p.start.toFixed(2)}–${p.end.toFixed(2)} s)${p.unsure ? " · unsure" : ""}`;
  const classes = ["sl-block", p.unsure && "unsure", p.added && "added", p.selected && "selected", p.current && "current", p.retiming && "retiming", p.moving && "moving", p.blocked && "blocked"];
  return (
    <div
      data-word={p.id}
      className={classes.filter(Boolean).join(" ")}
      title={p.px < TEXT_MIN_PX ? tip : undefined}
      style={{ left: `${p.left}%`, width: `max(2px, ${p.width}%)`, top: p.top, height: p.height, "--block-color": p.color } as CSSProperties}
    >
      <span data-handle={RETIME.START} data-word={p.id} className="sl-handle start" style={{ width: hw }} />
      <span data-handle={RETIME.END} data-word={p.id} className="sl-handle end" style={{ width: hw }} />
      {p.px >= TEXT_MIN_PX && (
        <span className="sl-block-text" style={{ paddingInline: hw, lineHeight: `${p.height}px` }}>
          {p.retiming ? `${p.start.toFixed(2)}–${p.end.toFixed(2)}` : p.text}
        </span>
      )}
    </div>
  );
});
