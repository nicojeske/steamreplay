// How the panels share the window: what is shown, and how big, for the window's size and the stored
// layout. In a small window the video keeps its room: the columns get narrower, then Library and Jobs
// step aside, the timeline gives up title rows, and Export folds to its title line.

import type { UiValues } from "../state/ui";

/** What the user can drag the stored sizes to, px. The room there is can end it before. */
export const LIMITS = {
  leftWidth: [220, 480],
  jobsHeight: [120, 640],
  rightWidth: [300, 560],
  exportHeight: [150, 560],
  timelineHeight: [170, 640],
  clipLaneHeight: [120, 900],
} as const;

/** What stands in the middle: a recording (also one that is empty or still opening), a clip, or neither. Only a recording has a right column. */
export type Screen = "recording" | "clip" | "none";

/** Both columns and the middle between them, px; 0 for a column that isn't there. */
export type Columns = { left: number; right: number; middle: number };

/** What the user has set. The window never changes it, so everything comes back when it grows. */
export type Layout = Pick<
  UiValues,
  | "libraryOpen"
  | "jobsOpen"
  | "leftWidth"
  | "rightWidth"
  | "rightOpen"
  | "draggedColumns"
  | "jobsHeight"
  | "exportHeight"
  | "exportFolded"
  | "timelineHeight"
  | "floating"
  | "exportUnfolded"
>;

export type Fit = Columns & {
  screen: Screen;
  /** Whether Library and Jobs have room beside the middle; else they float over it. */
  leftHasRoom: boolean;
  /** How wide the columns can be dragged. */
  leftMax: number;
  rightMax: number;
  floating: Layout["floating"];
  jobsHeight: number;
  jobsMax: number;
  timelineHeight: number;
  timelineMax: number;
  /** The window is too low for Highlights and Export. */
  exportCrowded: boolean;
  exportFolded: boolean;
  exportHeight: number;
  exportMax: number;
  /** The height between the top bar and the status bar. */
  body: number;
  /** The most the clip editor's tracks get beside the video. */
  clipTracksMax: number;
  /** The clip editor has little width: its track headers are narrow. */
  clipNarrow: boolean;
};

// As in the style sheets: --topbar-h, --statusbar-h, --gap, .rail, .transport, .clip-bar.
const BARS = 36 + 25;
const GAP = 6;
const RAIL = 42;
const CONTROLS = 36;
const CLIP_BAR = 46;

/** Under `keep` the columns get narrower; under `least` the left one has no room. */
const MIDDLE = {
  recording: { keep: 640, least: 560 },
  none: { keep: 640, least: 560 },
  clip: { keep: 980, least: 880 },
};
const NARROWEST = { left: LIMITS.leftWidth[0], right: LIMITS.rightWidth[0] };
/** The height of the video, without its controls, that the timeline and the clip's tracks make room for. */
const VIDEO = 360;
const CLIP_VIDEO = 300;
const LOW_TIMELINE = 230;
const LOW_CLIP_TRACKS = 190;
/** Highlights beside an unfolded Export: where it folds by itself, and the least once it was unfolded all the same. */
const HIGHLIGHTS = 400;
const LOW_HIGHLIGHTS = 160;
/** The Library above Jobs. */
const LIBRARY = 300;
const NARROW_CLIP = 960;

const clamp = (v: number, [min, max]: readonly [number, number]) => Math.min(Math.max(v, min), Math.max(min, max));

type Pair = { left: number; right: number };

/** Both widths on their way from `from` to `to`, `px` further together, each by the same share of its own way. */
function towards(from: Pair, to: Pair, px: number): Pair {
  const way = Math.abs(to.left - from.left) + Math.abs(to.right - from.right);
  const share = way === 0 ? 0 : clamp(px / way, [0, 1]);
  const left = from.left + (to.left - from.left) * share;
  const right = from.right + (to.right - from.right) * share;
  return { left: Math.round(left), right: Math.round(left + right) - Math.round(left) };
}

/** The widths of the columns that are `shown`, with `free` px for them and the middle. */
function columnsIn(free: number, screen: Screen, shown: { left: boolean; right: boolean }, layout: Layout): Columns {
  const { keep, least } = MIDDLE[screen];
  const only = (widths: Pair): Pair => ({ left: shown.left ? widths.left : 0, right: shown.right ? widths.right : 0 });
  const withMiddle = (pair: Pair): Columns => ({ ...pair, middle: free - pair.left - pair.right });
  const narrowed = (from: Pair, middle: number) => withMiddle(towards(from, only(NARROWEST), from.left + from.right + middle - free));

  const stored = only({ left: layout.leftWidth, right: layout.rightWidth });
  const dragged = layout.draggedColumns;
  if (dragged && dragged.left > 0 === shown.left && dragged.right > 0 === shown.right) {
    const more = free - (dragged.left + dragged.right + dragged.middle);
    const columns = more >= 0 ? withMiddle(towards(dragged, stored, more)) : narrowed(dragged, Math.min(keep, dragged.middle));
    if (columns.middle >= least) return columns;
  }
  return narrowed(stored, keep);
}

export function fitWindow({ width, height }: { width: number; height: number }, screen: Screen, layout: Layout): Fit {
  const { least } = MIDDLE[screen];
  const right = screen === "recording" && layout.rightOpen;
  // Without a rail at the right, the panels keep a gap from the window's edge.
  const free = (left: boolean) => width - RAIL - (screen === "recording" ? RAIL : GAP) - (left ? GAP : 0) - (right ? GAP : 0);
  const leftHasRoom = free(true) - NARROWEST.left - (right ? NARROWEST.right : 0) >= least;
  const left = leftHasRoom && (layout.libraryOpen || layout.jobsOpen);
  const columns = columnsIn(free(left), screen, { left, right }, layout);
  const spare = Math.max(0, columns.middle - least);

  const body = height - BARS;
  const jobsMax = clamp(body - GAP - LIBRARY, LIMITS.jobsHeight);
  const video = Math.min(VIDEO, Math.round((columns.middle * 9) / 16));
  const timelineMax = clamp(body - GAP - CONTROLS - video, [LOW_TIMELINE, LIMITS.timelineHeight[1]]);
  const exportCrowded = body - GAP - layout.exportHeight < HIGHLIGHTS;
  const exportMax = clamp(body - GAP - (layout.exportUnfolded ? LOW_HIGHLIGHTS : HIGHLIGHTS), LIMITS.exportHeight);

  return {
    ...columns,
    screen,
    leftHasRoom,
    leftMax: clamp(columns.left + spare, LIMITS.leftWidth),
    rightMax: clamp(columns.right + spare, LIMITS.rightWidth),
    floating: leftHasRoom ? null : layout.floating,
    jobsHeight: Math.min(layout.jobsHeight, jobsMax),
    jobsMax,
    timelineHeight: Math.min(layout.timelineHeight, timelineMax),
    timelineMax,
    exportCrowded,
    exportFolded: !layout.exportUnfolded && (exportCrowded || layout.exportFolded),
    exportHeight: Math.min(layout.exportHeight, exportMax),
    exportMax,
    body,
    clipTracksMax: clamp(body - CLIP_BAR - 2 * GAP - CONTROLS - CLIP_VIDEO, [LOW_CLIP_TRACKS, LIMITS.clipLaneHeight[1]]),
    clipNarrow: screen === "clip" && columns.middle < NARROW_CLIP,
  };
}

/**
 * What to store once a column of `fit` is dragged to `width`. The other column stays as it is on
 * screen and keeps its stored width. Where the window has no room for all of them, the columns are
 * remembered as they are now, as `fitWindow` would otherwise share the room out again.
 */
export function dragColumn(fit: Fit, side: "left" | "right", width: number, stored: Layout): Partial<Layout> {
  const now: Columns = { left: fit.left, right: fit.right, middle: fit.middle + fit[side] - width, [side]: width };
  const otherIsNarrowed = side === "left" ? fit.right > 0 && fit.right < stored.rightWidth : fit.left > 0 && fit.left < stored.leftWidth;
  const draggedColumns = otherIsNarrowed || now.middle < MIDDLE[fit.screen].keep ? now : null;
  return { ...(side === "left" ? { leftWidth: width } : { rightWidth: width }), draggedColumns };
}
