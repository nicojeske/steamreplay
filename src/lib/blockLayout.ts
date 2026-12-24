/**
 * Where the titled blocks of a timeline track go: highlights and exports. Pure maths, no DOM.
 *
 * With several rows a block with its title is a frame, and each frame takes the first row that is
 * free at its place. With one row the title stands in its block, or beside it when there is room.
 */

import type { Segment } from "../bindings";
import { segmentBoxes, timeToPx, type LaneView } from "./laneGeometry";

/** Blocks are at least this wide, so a short one stays visible and clickable at any zoom. */
export const MIN_BLOCK_PX = 4;
/** A row of blocks, and a block in it, px. */
export const BLOCK_ROW_H = 23;
export const BLOCK_H = 20;
/** Above the first row, px. */
export const BLOCK_TOP = 2;
const MAX_ROWS = 6;

/** A title is cut off here, unless its block is longer. */
const MAX_TITLE_PX = 190;
/** Between two frames in a row, and between a block and the title beside it. */
const FRAME_GAP_PX = 6;
const BESIDE_GAP_PX = 4;
/** Less room than this isn't worth a title, in a block and beside one; there a whole title may be shorter. */
const MIN_INSIDE_PX = 46;
const MIN_BESIDE_PX = 60;
/** Without room for the title its icon stands in the block, if that is at least this wide. */
const MIN_ICON_PX = 16;
/** Blocks are drawn this far past the lane's edges, so that their own edge there is out of sight. */
const OVERHANG_PX = 4;
/** A click this far beside a segment still counts as on it. */
const PICK_TOLERANCE_PX = 2;

/** An icon before a title, and what a title takes beside its text and icons: padding, and the gap after each icon. */
export const ICON_PX = 12;
const ICON_GAP_PX = 4;
const TITLE_PAD_PX = 12;

/** The room for a whole title of `textW` px with `icons` icons. */
export const titleWidth = (textW: number, icons: number) => textW + icons * (ICON_PX + ICON_GAP_PX) + TITLE_PAD_PX;

type Box = { x: number; w: number };

export type BlockItem = {
  segments: readonly Segment[];
  /** What the whole title takes, with its icons and padding, px. */
  titleW: number;
};

/** A block in sight, in px from the lane's left edge and cut off just outside the lane. */
export type PlacedBlock = Box & {
  /** Its item. */
  index: number;
  /** From the top, 0 the first. */
  row: number;
  /** One per segment that is in sight. `x` and `w` span them, and the title if that is a frame's. */
  boxes: (Box & { segment: number })[];
  /** `null`: no room for it, not even for its icon alone. */
  title: (Box & { place: "frame" | "in" | "beside" | "icon" }) | null;
  /** The higher one lies on top: the shorter one, so that both can be clicked. */
  z: number;
};

/** A block in sight or not, before it is cut off at the lane's edges; `end` is that of its last segment. */
export type LaidBlock = Omit<PlacedBlock, "boxes" | "z"> & { boxes: Box[]; end: number };

type Lane = { view: LaneView; width: number };

/**
 * Lays `items`, which are in time order, out in `rows` rows of a lane `width` px wide: one block each,
 * also for those out of sight, so that panning never moves one to another row.
 */
export function layOut(items: readonly BlockItem[], { view, width }: Lane, rows: number): LaidBlock[] {
  const blocks = items.map(({ segments, titleW }, index) => {
    const boxes = segmentBoxes(segments, (t) => timeToPx(view, width, t), MIN_BLOCK_PX);
    const last = boxes[boxes.length - 1];
    return { index, titleW, boxes, x: boxes[0].x, end: last.x + last.w };
  });
  return rows > 1 ? stacked(blocks, rows) : inOneRow(blocks, width);
}

/** The blocks in sight of a lane `width` px wide. */
export function inSight(laid: readonly LaidBlock[], width: number): PlacedBlock[] {
  const byLength = [...laid].sort((a, b) => b.w - a.w);
  const z = new Map(byLength.map((b, i) => [b.index, i + 1]));
  const [from, to] = [-OVERHANG_PX, width + OVERHANG_PX];
  const cut = <T extends Box>(box: T): T => {
    const x = Math.max(from, box.x);
    return { ...box, x, w: Math.min(to, box.x + box.w) - x };
  };
  return laid
    .filter((b) => b.end > 0 && b.x < width)
    .map(({ index, row, x, w, boxes, title }) => ({
      index,
      row,
      ...cut({ x, w }),
      boxes: boxes.map((box, segment) => cut({ ...box, segment })).filter((box) => box.w > 0),
      title: title && cut(title),
      z: z.get(index) ?? 0,
    }));
}

type Block = { index: number; titleW: number; boxes: Box[]; x: number; end: number };

function stacked(blocks: readonly Block[], rows: number): LaidBlock[] {
  /** Where each row is free again. */
  const free = Array.from({ length: rows }, () => -Infinity);
  return blocks.map(({ index, titleW, boxes, x, end }) => {
    const firstFree = free.findIndex((f) => f <= x);
    const framed = firstFree >= 0;
    // Without a free row it is only its block, where that covers the least of a title.
    const row = framed ? firstFree : free.indexOf(Math.min(...free));
    const w = framed ? Math.max(end - x, Math.min(MAX_TITLE_PX, titleW)) : end - x;
    free[row] = Math.max(free[row], x + w + FRAME_GAP_PX);
    return { index, row, x, w, end, boxes, title: framed ? { x, w, place: "frame" } : iconIn(longest(boxes)) };
  });
}

function inOneRow(blocks: readonly Block[], width: number): LaidBlock[] {
  const length = (b: Block) => b.end - b.x;
  /** `a` lies on `b`; of two equal ones the later. */
  const above = (a: Block, b: Block) => length(a) < length(b) || (length(a) === length(b) && a.index > b.index);
  return blocks.map((b) => {
    const { index, titleW, boxes, x, end } = b;
    const place = { index, row: 0, x, w: length(b), end, boxes };
    const covers = blocks.filter((o) => o !== b && above(o, b) && o.end > x && o.x < end);
    const inside = longest(boxes.flatMap((box) => freeIn(box, covers, width)));
    if (inside && inside.w >= MIN_INSIDE_PX) return { ...place, title: { ...inside, place: "in" } };
    // A block that starts before this one ends takes the place beside it, or its title may.
    const taken = blocks.some((o) => o !== b && o.x <= end && (o.end > end || (o.end === end && above(o, b))));
    const next = Math.min(width, ...blocks.filter((o) => o.x > end).map((o) => o.x));
    const room = next - end - 2 * BESIDE_GAP_PX;
    if (taken || room < Math.min(MIN_BESIDE_PX, titleW)) return { ...place, title: iconIn(inside) };
    return { ...place, title: { x: end + BESIDE_GAP_PX, w: Math.min(room, titleW), place: "beside" } };
  });
}

/** The stretches of `box` in sight that none of `covers`, in time order, lies on. */
function freeIn(box: Box, covers: readonly Block[], width: number): Box[] {
  const out: Box[] = [];
  let x = Math.max(0, box.x);
  const end = Math.min(width, box.x + box.w);
  for (const c of covers) {
    if (Math.min(c.x, end) > x) out.push({ x, w: Math.min(c.x, end) - x });
    x = Math.max(x, c.end);
  }
  if (end > x) out.push({ x, w: end - x });
  return out;
}

const iconIn = (box: Box | null): LaidBlock["title"] => (box && box.w >= MIN_ICON_PX ? { ...box, place: "icon" } : null);

const longest = (boxes: readonly Box[]) => boxes.reduce<Box | null>((best, b) => (best && best.w >= b.w ? best : b), null);

/** The segment at `x` px, if any; `boxes` are a placed block's. */
export const segmentAt = (boxes: readonly (Box & { segment: number })[], x: number): number | null =>
  boxes.find((b) => x >= b.x - PICK_TOLERANCE_PX && x <= b.x + b.w + PICK_TOLERANCE_PX)?.segment ?? null;

/** The height of a track's lane with `rows` rows of blocks, px. */
export const blocksHeight = (rows: number) => 2 * BLOCK_TOP + rows * BLOCK_ROW_H;

/** How many rows `count` highlights get in `room` px: as many as fit, so that the rows don't change with the zoom. */
export const highlightRows = (room: number, count: number) =>
  Math.max(1, Math.min(MAX_ROWS, count, Math.floor((room - 2 * BLOCK_TOP) / BLOCK_ROW_H)));

type Point = { x: number; y: number };
export type Line = [from: Point, to: Point];

/** The lines that join `members`, which are in time order, from one to the next: what is in sight of a lane `width` px wide. */
export function joiningLines(members: readonly LaidBlock[], width: number): Line[] {
  const points = members.map(({ x, row }) => ({ x: x + MIN_BLOCK_PX / 2, y: BLOCK_TOP + row * BLOCK_ROW_H + BLOCK_H / 2 }));
  return points.slice(1).flatMap((b, i) => {
    const a = points[i];
    if (b.x < 0 || a.x > width) return [];
    const at = (x: number): Point => ({ x, y: b.x === a.x ? a.y : a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y) });
    return [[a.x < 0 ? at(0) : a, b.x > width ? at(width) : b]];
  });
}
