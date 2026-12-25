import { memo } from "react";
import { WORD_LABEL_H } from "../../lib/laneGeometry";

type Props = {
  id: string;
  text: string;
  /** The middle of its block, in % of the sheet. */
  middle: number;
  /** Where the label starts, in px from there: the same at every zoom, unless a neighbour moved it. */
  offset: number;
  top: number;
  unsure: boolean;
  selected: boolean;
  current: boolean;
  moving: boolean;
};

/**
 * The text of a word whose block is too narrow for it, above or below the block (`placeWordLabels`). It carries
 * `data-word` as the block does, so the pointer does the same on it. Its marks combine: unsure is an amber line,
 * selected and current (being spoken) are a background each, and both together the spoken one with an outline.
 */
export const WordLabel = memo(function WordLabel(p: Props) {
  const classes = ["sl-word-label", p.unsure && "unsure", p.selected && "selected", p.current && "current", p.moving && "moving"];
  return (
    <span data-word={p.id} className={classes.filter(Boolean).join(" ")} style={{ left: `calc(${p.middle}% + ${p.offset}px)`, top: p.top, height: WORD_LABEL_H }}>
      {p.text}
    </span>
  );
});
