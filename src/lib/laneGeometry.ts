/**
 * Lane geometry: the pure maths of a zoomable timeline lane, shared by the recording editor's
 * timeline (`state/view.ts`) and the clip editor's Speakers lane. No React, no DOM.
 *
 * A view is the visible stretch `{start, end}` in seconds. It stays inside `ViewLimits`: no part
 * past either end of the timeline, at least `minSpan` seconds on screen, at most the whole timeline.
 * On a track `width` px wide a time `t` sits at `timeToPx(view, width, t)` px from its left edge.
 *
 * Follows Fireshare's laneView.js / laneLayout.js (e0b3d6d9), but with the recording timeline's
 * follow (page at 90 %, land at 10 %) and reveal (centre), so both SteamReplay lanes behave alike.
 */

/** The visible stretch of a timeline, in seconds; `start < end`. */
export type LaneView = { start: number; end: number };

/** What a view must stay inside: the timeline's length and the smallest span on screen, in seconds. */
export type ViewLimits = { duration: number; minSpan: number };

export const spanOf = (view: LaneView) => view.end - view.start;

/** Pulls a view into its limits, keeping its start where it can and growing to the right. */
export function clampView(view: LaneView, { duration, minSpan }: ViewLimits): LaneView {
  const span = Math.min(Math.max(view.end - view.start, minSpan), Math.max(duration, minSpan));
  let start = view.start;
  if (start + span > duration) start = duration - span;
  if (start < 0) start = 0;
  return { start, end: start + span };
}

/** The whole timeline. */
export const fitView = (limits: ViewLimits) => clampView({ start: 0, end: limits.duration }, limits);

/** Scales the span by `factor` (< 1 zooms in) so that `anchor` stays at the same place on screen. */
export function zoomAround(view: LaneView, factor: number, anchor: number, limits: ViewLimits): LaneView {
  const span = spanOf(view);
  const rel = (anchor - view.start) / span;
  const newSpan = span * factor;
  const start = anchor - rel * newSpan;
  return clampView({ start, end: start + newSpan }, limits);
}

/** Moves the view by `seconds` (negative: earlier), keeping the zoom. */
export const panBy = (view: LaneView, seconds: number, limits: ViewLimits) =>
  clampView({ start: view.start + seconds, end: view.end + seconds }, limits);

/** A followed playhead pages the view once it passes this share of the span... */
const FOLLOW_EDGE = 0.9;
/** ...and lands this share of a span in from the left edge. */
const FOLLOW_LEAD = 0.1;

/**
 * While playing: the same view (the same object) while `t` is in its first 90 %; otherwise the
 * view that puts `t` 10 % in from the left edge (a page forward, or a jump after a seek).
 */
export function followView(view: LaneView, t: number, limits: ViewLimits): LaneView {
  const span = spanOf(view);
  if (t >= view.start && t <= view.start + span * FOLLOW_EDGE) return view;
  const start = t - span * FOLLOW_LEAD;
  return clampView({ start, end: start + span }, limits);
}

/** Brings `t` into view, centred and keeping the zoom; the same view (object) when `t` is visible. */
export function revealView(view: LaneView, t: number, limits: ViewLimits): LaneView {
  if (t >= view.start && t <= view.end) return view;
  const half = spanOf(view) / 2;
  return clampView({ start: t - half, end: t + half }, limits);
}

/** Where time `t` sits on a track `width` px wide that shows `view`, in px from its left edge. */
export const timeToPx = (view: LaneView, width: number, t: number) => ((t - view.start) / spanOf(view)) * width;

/** The time at `px` from the left edge of a track `width` px wide that shows `view`. */
export const pxToTime = (view: LaneView, width: number, px: number) => view.start + (px / width) * spanOf(view);

/** The Clip lane zooms in no further than this. */
export const MAX_PX_PER_SECOND = 300;
/** The Clip lane's smallest span before its track has a width. */
const MIN_CLIP_SPAN_S = 1;

/** A Clip lane's limits: the whole Clip at the most, MAX_PX_PER_SECOND on a track `width` px wide at the least. */
export const limitsFor = (duration: number, width: number): ViewLimits => ({
  duration,
  minSpan: width > 0 ? width / MAX_PX_PER_SECOND : MIN_CLIP_SPAN_S,
});

/** Ruler steps in seconds; the first one that leaves enough room between labels wins. */
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MIN_TICK_GAP_PX = 80;

/** The ruler step for a zoom of `pxPerSecond`: the smallest that keeps ticks `minGapPx` apart. */
export const tickStep = (pxPerSecond: number, minGapPx = MIN_TICK_GAP_PX) =>
  TICK_STEPS.find((s) => s * pxPerSecond >= minGapPx) ?? TICK_STEPS[TICK_STEPS.length - 1];

/** Seconds rounded to the millisecond. */
export const roundS = (t: number) => Math.round(t * 1000) / 1000;

/** Multiples of `step` in `[from, to]`, inside `0..duration`, rounded to the millisecond. */
export function ticksBetween(from: number, to: number, step: number, duration: number): number[] {
  const out: number[] = [];
  for (let k = Math.max(0, Math.ceil(from / step - 1e-9)); k * step <= Math.min(to, duration) + 1e-9; k++)
    out.push(roundS(k * step));
  return out;
}

/**
 * The index of the next (`1`) or previous (`-1`) of the items that start at `starts` (in any order),
 * seen from `t`; -1 when there is none. The one at `current`, which playback just runs on from, doesn't count.
 */
export function itemInTime(starts: readonly number[], dir: 1 | -1, t: number, current: number | null = null): number {
  const eps = 0.01;
  let best = -1;
  starts.forEach((s, i) => {
    if (i === current || (s - t) * dir <= eps) return;
    if (best < 0 || (starts[best] - s) * dir > 0) best = i;
  });
  return best;
}

/** What a wheel event asks for: scale the span by `zoom` around the pointer, or pan by `pan` px. */
export type WheelIntent = { zoom: number } | { pan: number };

type WheelLike = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey" | "ctrlKey" | "metaKey">;

/** Px per line for a wheel that reports lines (`deltaMode` 1). */
const LINE_PX = 16;
const ZOOM_PER_PX = 0.0015;
/** A trackpad pinch arrives as Ctrl+wheel with deltas of a few px: scaled by this, up to a mouse notch. */
const PINCH_SCALE = 8;
const MAX_PINCH_PX = 100;

/**
 * Plain wheel zooms (down: out); Ctrl/Cmd+wheel and a trackpad pinch do the same. Shift+wheel and a
 * sideways swipe pan.
 */
export function wheelIntent(e: WheelLike): WheelIntent {
  const delta = e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaY;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return { pan: e.shiftKey ? delta || e.deltaX : e.deltaX };
  const px = e.ctrlKey || e.metaKey ? Math.sign(delta) * Math.max(Math.abs(delta), Math.min(Math.abs(delta) * PINCH_SCALE, MAX_PINCH_PX)) : delta;
  return { zoom: Math.exp(px * ZOOM_PER_PX) };
}

// --- vertical layout of the Clip lane: px from the track's top edge ---------------------------

export const RULER_H = 18;
export const ROW_H = 44;
export const WAVE_H = 48;
export const LAUGH_H = 14;
const PAD = 4;
/** Room for the track's horizontal scrollbar. */
const SCROLLBAR = 16;
/** The lane panel around the track: toolbar and its border, the body's padding, the track's border. */
const LANE_CHROME = 60;
/** Until the user drags the splitter, the lane takes at most this share of the editor. */
const FIT_SHARE = 0.6;

export type LaneLayout = {
  rowCount: number;
  rowTop: (i: number) => number;
  /** Below the last Speaker row. */
  rowsEnd: number;
  /** The waveform row, when there is one. */
  waveY: number;
  laughY: number;
  /** The track itself. */
  trackHeight: number;
  /** The track and its scrollbar. */
  height: number;
};

/**
 * Top to bottom: the ruler, a row per Speaker (its turns and word blocks), the waveform (when asked
 * for), Laughter, padding and the scrollbar.
 */
export function laneLayout(rowCount: number, rows: { wave?: boolean } = {}): LaneLayout {
  const rowsEnd = RULER_H + rowCount * ROW_H;
  const waveY = rowsEnd;
  const laughY = waveY + (rows.wave ? WAVE_H : 0);
  const trackHeight = laughY + LAUGH_H + PAD;
  return { rowCount, rowTop: (i) => RULER_H + i * ROW_H, rowsEnd, waveY, laughY, trackHeight, height: trackHeight + SCROLLBAR };
}

/** The Speaker row at `y`: the first above the rows, `rowCount` (a new Speaker) anywhere below the last. */
export function rowAtY(layout: LaneLayout, y: number): number {
  if (y < RULER_H) return 0;
  if (y >= layout.rowsEnd) return layout.rowCount;
  return Math.floor((y - RULER_H) / ROW_H);
}

/** What lies at a y of the track: the ruler, a Speaker row, the waveform or Laughter (and below). */
export type LaneZone = { zone: "ruler" } | { zone: "row"; row: number } | { zone: "wave" } | { zone: "laugh" };

export function zoneAt(layout: LaneLayout, y: number): LaneZone {
  if (y < RULER_H) return { zone: "ruler" };
  if (y < layout.rowsEnd) return { zone: "row", row: Math.floor((y - RULER_H) / ROW_H) };
  if (y < layout.laughY) return { zone: "wave" };
  return { zone: "laugh" };
}

/**
 * Ids of the word blocks a Shift+drag rectangle touches: `a`..`b` seconds and `y0`..`y1` track px,
 * each in any order. A block touches when it overlaps in time (a shared edge counts) and lies in a
 * row the rectangle spans.
 */
export function wordsInRect(
  words: readonly { id: string; speaker: string; start: number; end: number }[],
  labels: readonly string[],
  layout: LaneLayout,
  rect: { a: number; b: number; y0: number; y1: number },
): string[] {
  const t0 = Math.min(rect.a, rect.b);
  const t1 = Math.max(rect.a, rect.b);
  const y0 = Math.min(rect.y0, rect.y1);
  const y1 = Math.max(rect.y0, rect.y1);
  return words
    .filter((w) => {
      const r = labels.indexOf(w.speaker);
      if (r < 0 || w.end < t0 || w.start > t1) return false;
      const top = layout.rowTop(r);
      return top < y1 && top + ROW_H > y0;
    })
    .map((w) => w.id);
}

/**
 * What a pointer-down on the track starts:
 * - `boundary`: drag a turn boundary; `handle`: retime a word's edge;
 * - `word`: a click selects the word, a drag moves it (and the selection it is in);
 * - `toggle`: Shift+click adds or removes the word; `marquee`: Shift+drag selects with a rectangle;
 * - `turn` / `row-empty`: a drag draws a word, a click selects the turn / seeks;
 * - `range`: a drag in the ruler, the waveform or Laughter selects a time range, a click seeks.
 */
export type Gesture = "boundary" | "handle" | "word" | "toggle" | "marquee" | "turn" | "row-empty" | "range";

export function gestureFor(hit: { zone: LaneZone["zone"]; shift: boolean; boundary?: boolean; onWord?: boolean; handle?: boolean; onTurn?: boolean }): Gesture {
  if (hit.boundary) return "boundary";
  if (hit.onWord) return hit.handle ? "handle" : hit.shift ? "toggle" : "word";
  if (hit.zone !== "row") return "range";
  if (hit.shift) return "marquee";
  return hit.onTurn ? "turn" : "row-empty";
}

/** What a right-click on the track lands on: a word block, empty space on a Speaker row, or nothing (no menu). */
export type MenuTarget = "word" | "empty";

export const menuTargetFor = ({ zone, onWord }: { zone: LaneZone["zone"]; onWord: boolean }): MenuTarget | null =>
  zone !== "row" ? null : onWord ? "word" : "empty";

export type MenuAction = "edit" | "delete" | "move" | "insert" | "play" | "add";
/** A Speaker in the Move to Speaker submenu; `speaker` is its label, `null` a new Speaker. */
export type MenuItem = { id: string; label: string; key: string; speaker: string | null; disabled: boolean };
export type MenuEntry = { id: MenuAction; label: string; key: string; disabled: boolean; submenu?: MenuItem[] };

/**
 * What the right-click menu offers, as data. `count` is the words it acts on (the selection; a word
 * right-clicked outside it is selected first). `key` is the key or gesture that does the same. Entries
 * that cannot apply stay in the list, disabled: Edit text and Insert word after need exactly one word,
 * editing needs an editable lane, and `blocked(label)` says moving the words to that Speaker (`null`:
 * a new one) would make its words overlap.
 */
export function menuEntries(args: {
  target: MenuTarget;
  count: number;
  labels: readonly string[];
  nameOf: (label: string) => string;
  editable: boolean;
  blocked: (label: string | null) => boolean;
}): MenuEntry[] {
  const { target, count, labels, nameOf, editable, blocked } = args;
  if (target === "empty") return [{ id: "add", label: "Add word here", key: "Drag", disabled: !editable }];
  const one = count === 1;
  const speakers: MenuItem[] = [
    ...labels.map((l, i) => ({ id: l, label: nameOf(l), key: i < 9 ? String(i + 1) : "", speaker: l as string | null })),
    { id: "new", label: "New Speaker", key: "N", speaker: null },
  ].map((it) => ({ ...it, disabled: !editable || blocked(it.speaker) }));
  return [
    { id: "edit", label: "Edit text", key: "Enter", disabled: !editable || !one },
    { id: "delete", label: "Delete", key: "Del", disabled: !editable },
    { id: "move", label: "Move to Speaker", key: "1–9 / N", disabled: !editable, submenu: speakers },
    { id: "insert", label: "Insert word after", key: "", disabled: !editable || !one },
    { id: "play", label: "Play these words", key: "", disabled: false },
  ];
}

/** The lane panel's height before the user drags the splitter: every row fits, up to 60 % of the editor. */
export const laneHeightFit = (layout: LaneLayout, editorHeight: number) =>
  Math.min(layout.height + LANE_CHROME, Math.floor(editorHeight * FIT_SHARE));

/** Where a lane draws each of `segments`, in px, `toX` placing a time; at least `minW` wide, so a short one stays visible and clickable. */
export const segmentBoxes = (
  segments: readonly { startS: number; endS: number }[],
  toX: (t: number) => number,
  minW: number,
): { x: number; w: number }[] => segments.map((s) => ({ x: toX(s.startS), w: Math.max(toX(s.endS) - toX(s.startS), minW) }));

/** The segments of one item read as one: a thin connector across each gap between its `boxes`, in a lane `height` px high. */
export function fillConnectors(ctx: { fillRect(x: number, y: number, w: number, h: number): void }, boxes: readonly { x: number; w: number }[], height: number): void {
  boxes.slice(1).forEach(({ x }, i) => {
    const from = boxes[i].x + boxes[i].w;
    if (x > from) ctx.fillRect(from, height / 2 - 0.5, x - from, 1);
  });
}
