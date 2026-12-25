/**
 * Lane geometry: the pure maths of a zoomable timeline lane, shared by the recording editor's
 * timeline (`state/view.ts`) and the clip editor's tracks. No React, no DOM.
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
export const MAX_PX_PER_SECOND = 1200;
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

// --- the clip editor's tracks from top to bottom, in px ------------------------------------------

/** A Speaker's track, with the line below it: its word blocks, and a line for labels above and below them. */
export const ROW_H = 58;
/** A word block and where it starts in its row. */
export const WORD_H = 23;
export const WORD_TOP = 17;
/** A word's label, 1 px away from its block. */
export const WORD_LABEL_H = 14;
/** The row under the last Speaker that adds one, by its button or by dropping words on it. */
export const ADD_H = 26;
export const WAVE_H = 40;
export const LAUGH_H = 20;

/** The ruler over every timeline's tracks. */
export const RULER_H = 24;
/** The strip of the whole recording or clip below them. */
export const STRIP_H = 24;
/**
 * The heights of the Add Speaker row, the Audio track and the `spare` room under the tracks. While words
 * are dragged onto Add Speaker (`ontoNew`) it is a Speaker's row, with room for their labels. The Audio
 * track, or without one the spare room, gives up as much, so that the tracks don't get taller: a scrollbar
 * would narrow the lanes under the pointer.
 */
export function addRowHeights(ontoNew: boolean, audio: boolean): { add: number; wave: number; spare: number } {
  const grown = ontoNew ? ROW_H - ADD_H : 0;
  return { add: ADD_H + grown, wave: audio ? WAVE_H - grown : 0, spare: audio ? 0 : ROW_H - ADD_H - grown };
}

/** What stands in place around the tracks: toolbar, ruler and the strip with its line. */
const FIXED_H = 32 + RULER_H + STRIP_H + 1;
/** Until the user drags the divider, the tracks take at most this share of the editor. */
const FIT_SHARE = 0.6;

/** The Speakers' rows; a `y` counts from the first one's top edge. */
export type SpeakerRows = {
  rowCount: number;
  rowTop: (i: number) => number;
  /** Below the last Speaker, where Add Speaker starts. */
  rowsEnd: number;
  /** With Add Speaker. */
  height: number;
};

export function speakerRows(rowCount: number): SpeakerRows {
  const rowsEnd = rowCount * ROW_H;
  return { rowCount, rowTop: (i) => i * ROW_H, rowsEnd, height: rowsEnd + ADD_H };
}

/** The Speaker row at `y`: the first above the rows, `rowCount` (a new Speaker) anywhere below the last. */
export const rowAtY = (rows: SpeakerRows, y: number): number => Math.min(rows.rowCount, Math.max(0, Math.floor(y / ROW_H)));

/** What a point of the tracks stands for: a Speaker `row`, or only a `time` (ruler, Add Speaker, Audio, Laughter). */
export type LaneZone = "row" | "time";

export const zoneAt = (rows: SpeakerRows, y: number): LaneZone => (y >= 0 && y < rows.rowsEnd ? "row" : "time");

/** The panel's height before the user drags the divider: every track fits, up to 60 % of the editor. `speakers` is `null` without a transcript. */
export function tracksHeightFit({ speakers, audio }: { speakers: number | null; audio: boolean }, editorHeight: number): number {
  const rows = speakers === null ? 0 : speakerRows(speakers).height + addRowHeights(false, audio).spare;
  const tracks = rows + (audio ? WAVE_H : 0) + LAUGH_H;
  return Math.min(FIXED_H + tracks, Math.floor(editorHeight * FIT_SHARE));
}

/** Below this zoom, in px per second, words are too narrow for their text. */
const WORDS_MIN_PX_PER_SECOND = 75;

/** Whether a turn shows its text as a whole, with its words as a thin strip below, instead of a text in each word. */
export const turnsShowText = (pxPerSecond: number) => pxPerSecond < WORDS_MIN_PX_PER_SECOND;

/** Room on each side of a word's text in its block. */
const WORD_PAD = 3;
/** Room on each side of the text in a label (as `.sl-word-label`), and between two labels on a line. */
const WORD_LABEL_PAD = 2;
const WORD_LABEL_GAP = 2;
/** The narrowest a block is drawn, and how much of a block its label still touches, px. */
const MIN_WORD_PX = 2;
const WORD_LABEL_TOUCH = 1;

/** How wide a text is in the tracks' font, px. */
export type TextMeasure = (text: string) => number;

/** Whether the whole `text` of a word goes into its block, `width` px wide. Otherwise it gets a label. */
export const wordFits = (text: string, width: number, measure: TextMeasure) => measure(text) + 2 * WORD_PAD <= width;

/**
 * What stands in a word's block, `width` px wide: the word, or while an edge is dragged (`retiming`) the live
 * times; `null`: nothing fits. Times that don't fit leave the word, so that no text is ever cut.
 */
export function wordBlockText(word: { text: string; start: number; end: number }, width: number, measure: TextMeasure, retiming: boolean): string | null {
  const times = `${word.start.toFixed(2)}–${word.end.toFixed(2)}`;
  if (retiming && wordFits(times, width, measure)) return times;
  return wordFits(word.text, width, measure) ? word.text : null;
}

/** A word's label: on the line above or below the blocks, `left` px from the start of the clip. */
export type WordLabelBox = { line: "above" | "below"; left: number; width: number };

/** Where a label's top is, seen from its block's. */
export const wordLabelTop = (line: WordLabelBox["line"], block: { top: number; height: number }) =>
  line === "above" ? block.top - WORD_LABEL_H - 1 : block.top + block.height + 1;

/**
 * The labels of the words that don't fit their blocks, by word id. A label is centred on its block, or
 * as near to that as the lane's ends and the label before it allow, on the line where it is moved less
 * (above, if both are the same). One that would no longer touch its block, or would reach past the
 * clip's end, is left out. Each Speaker's
 * labels are apart from the others'. Takes all words of the clip, so that a pan changes nothing.
 */
export function placeWordLabels(
  words: readonly { id: string; text: string; speaker: string; start: number; end: number }[],
  { pxPerSecond, duration }: { pxPerSecond: number; duration: number },
  measure: TextMeasure,
): Map<string, WordLabelBox> {
  const wordLabels = new Map<string, WordLabelBox>();
  /** Where each Speaker's next label can start, on either line. */
  const free = new Map<string, { above: number; below: number }>();
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    const x = w.start * pxPerSecond;
    const blockWidth = (w.end - w.start) * pxPerSecond;
    if (wordFits(w.text, blockWidth, measure)) continue;
    const width = measure(w.text) + 2 * WORD_LABEL_PAD;
    const ideal = Math.max(0, Math.min(x + blockWidth / 2 - width / 2, duration * pxPerSecond - width));
    const from = free.get(w.speaker) ?? { above: 0, below: 0 };
    const [above, below] = [Math.max(ideal, from.above), Math.max(ideal, from.below)];
    const line = above <= below ? "above" : "below";
    const left = Math.min(above, below);
    // Pushed past its block, or past the clip's end, where the lane cuts it off. The other line is no better.
    if (left > x + Math.max(blockWidth, MIN_WORD_PX) - WORD_LABEL_TOUCH || left + width > duration * pxPerSecond + 0.001) continue;
    free.set(w.speaker, { ...from, [line]: left + width + WORD_LABEL_GAP });
    wordLabels.set(w.id, { line, left, width });
  }
  return wordLabels;
}

/**
 * Ids of the word blocks a Shift+drag rectangle touches: `a`..`b` seconds and `y0`..`y1` px,
 * each in any order. A block touches when it overlaps in time (a shared edge counts) and lies in a
 * row the rectangle spans.
 */
export function wordsInRect(
  words: readonly { id: string; speaker: string; start: number; end: number }[],
  labels: readonly string[],
  rows: SpeakerRows,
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
      const top = rows.rowTop(r);
      return top < y1 && top + ROW_H > y0;
    })
    .map((w) => w.id);
}

/**
 * What a pointer-down on the tracks starts:
 * - `boundary`: drag a turn boundary; `handle`: retime a word's edge;
 * - `word`: a click selects the word, a drag moves it (and the selection it is in);
 * - `toggle`: Shift+click adds or removes the word; `marquee`: Shift+drag selects with a rectangle;
 * - `turn` / `row-empty`: a drag draws a word, a click selects the turn / seeks;
 * - `range`: a drag anywhere else (ruler, Audio, Laughter) selects a time range, a click seeks.
 */
export type Gesture = "boundary" | "handle" | "word" | "toggle" | "marquee" | "turn" | "row-empty" | "range";

export function gestureFor(hit: { zone: LaneZone; shift: boolean; boundary?: boolean; onWord?: boolean; handle?: boolean; onTurn?: boolean }): Gesture {
  if (hit.boundary) return "boundary";
  if (hit.onWord) return hit.handle ? "handle" : hit.shift ? "toggle" : "word";
  if (hit.zone !== "row") return "range";
  if (hit.shift) return "marquee";
  return hit.onTurn ? "turn" : "row-empty";
}

/** What a right-click on the track lands on: a word block, empty space on a Speaker row, or nothing (no menu). */
export type MenuTarget = "word" | "empty";

export const menuTargetFor = ({ zone, onWord }: { zone: LaneZone; onWord: boolean }): MenuTarget | null =>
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
  /** The key that moves the words to a new Speaker right now. */
  splitKey: string;
}): MenuEntry[] {
  const { target, count, labels, nameOf, editable, blocked, splitKey } = args;
  if (target === "empty") return [{ id: "add", label: "Add word here", key: "Drag", disabled: !editable }];
  const one = count === 1;
  const speakers: MenuItem[] = [
    ...labels.map((l, i) => ({ id: l, label: nameOf(l), key: i < 9 ? String(i + 1) : "", speaker: l as string | null })),
    { id: "new", label: "New Speaker", key: splitKey, speaker: null },
  ].map((it) => ({ ...it, disabled: !editable || blocked(it.speaker) }));
  return [
    { id: "edit", label: "Edit text", key: "Enter", disabled: !editable || !one },
    { id: "delete", label: "Delete", key: "Del", disabled: !editable },
    { id: "move", label: "Move to Speaker", key: `1–9 / ${splitKey}`, disabled: !editable, submenu: speakers },
    { id: "insert", label: "Insert word after", key: "", disabled: !editable || !one },
    { id: "play", label: "Play these words", key: "", disabled: false },
  ];
}

/** Where a lane draws each of `segments`, in px, `toX` placing a time; at least `minW` wide, so a short one stays visible and clickable. */
export const segmentBoxes = (
  segments: readonly { startS: number; endS: number }[],
  toX: (t: number) => number,
  minW: number,
): { x: number; w: number }[] => segments.map((s) => ({ x: toX(s.startS), w: Math.max(toX(s.endS) - toX(s.startS), minW) }));
