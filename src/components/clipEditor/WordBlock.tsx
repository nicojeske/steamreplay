import { memo, type CSSProperties } from "react";
import { RETIME } from "../../lib/correctionModel";

type Props = {
  id: string;
  text: string;
  start: number;
  end: number;
  /** Where the block goes on the sheet: `left` and `width` in % of it, `top` and `height` in px. */
  left: number;
  width: number;
  top: number;
  height: number;
  /** What stands in the block (`wordBlockText`); `null`: no room, and the block has a tooltip. */
  inside: string | null;
  color: string;
  unsure: boolean;
  added: boolean;
  selected: boolean;
  current: boolean;
  /** Its edge is being dragged, or it stretches with the selection. */
  retiming: boolean;
  /** Being dragged with its body: drawn above the others. */
  moving: boolean;
  /** Being dragged where there is no room for it: outlined red, and the drop changes nothing. */
  blocked: boolean;
};

/**
 * One word on its Speaker's track. Marks: `added` (typed, not placed yet) is
 * dashed, unsure is an outline with an amber line, a current word (being spoken) glows, a selected one is
 * outlined, one dragged where there is no room is outlined red. The pointer handling is `useTrackGestures`': the block carries `data-word`, its edge handles
 * `data-handle` (a `RETIME` edge) as well.
 */
export const WordBlock = memo(function WordBlock(p: Props) {
  const tip = `${p.text} (${p.start.toFixed(2)}–${p.end.toFixed(2)} s)${p.unsure ? " · unsure" : ""}`;
  const classes = ["sl-block", p.unsure && "unsure", p.added && "added", p.selected && "selected", p.current && "current", p.retiming && "retiming", p.moving && "moving", p.blocked && "blocked"];
  return (
    <div
      data-word={p.id}
      className={classes.filter(Boolean).join(" ")}
      title={p.inside === null ? tip : undefined}
      style={{ left: `${p.left}%`, width: `max(2px, ${p.width}%)`, top: p.top, height: p.height, "--block-color": p.color } as CSSProperties}
    >
      <span data-handle={RETIME.START} data-word={p.id} className="sl-handle start" />
      <span data-handle={RETIME.END} data-word={p.id} className="sl-handle end" />
      {p.inside !== null && (
        <span className="sl-block-text" style={{ lineHeight: `${p.height}px` }}>
          {p.inside}
        </span>
      )}
    </div>
  );
});
