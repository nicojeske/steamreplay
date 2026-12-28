import { create } from "zustand";
import { settingsAppId } from "../lib/appId";
import type { ListSort } from "../lib/gagList";
import type { TrackKey } from "../lib/tracks";
import type { Columns } from "../lib/windowFit";

export type Theme = "system" | "dark" | "light";
/** The tabs of the right column's upper panel and of its lower one. */
export type TopTab = "highlights" | "moments";
export type BottomTab = "export" | "info";
/** The tabs of the Jobs panel. */
export type JobsTab = "jobs" | "review";
export type KindFilter = "all" | "background" | "clip";
export type MomentsFilter = "all" | "loud" | "markers";
export type MomentsSort = "rank" | "time";
export type HighlightsSort = ListSort;
/** The rows of the recording's timeline that can be hidden: `curve` is Laughter or Loudness, a `TrackKey` a Track's lane. */
export type TrackId = "highlights" | "moments" | "exports" | "markers" | "curve" | TrackKey;

/**
 * Layout and view preferences of this machine. Kept in `localStorage`; the defaults must work without it.
 * What opens, closes and switches panels is in `panels.ts`; how much of the sizes fits into the window, in `windowFit.ts`.
 */
type Prefs = {
  theme: Theme;
  libraryOpen: boolean;
  jobsOpen: boolean;
  /** Below the Library; alone in the column, Jobs takes all of it. */
  jobsHeight: number;
  /** The column of Library and Jobs, and the right column. */
  leftWidth: number;
  rightWidth: number;
  /** Both columns and the middle as the user left them when they last dragged one in a window too narrow for all; else `null`. */
  draggedColumns: Columns | null;
  /** Closed, the right column keeps its tabs: they show again when it opens. */
  rightOpen: boolean;
  bottomTab: BottomTab;
  exportHeight: number;
  /** The panel of Export and Info shows only its title line. */
  exportFolded: boolean;
  timelineHeight: number;
  /** The clip editor's transcript, as a share of the width it has beside the video. */
  transcriptShare: number;
  /** The height of the clip editor's tracks; `null` until the user drags their divider (they then all fit). */
  clipLaneHeight: number | null;
  lastSessionId: string | null;
  /** The collapsed game groups in the library, by the appid settings are kept under (`settingsAppId`). */
  collapsedGames: string[];
  kindFilter: KindFilter;
  /** Leave background recordings under 1 minute out of the library. */
  hideShort: boolean;
  detectionOpen: boolean;
  loudnessLane: boolean;
  /** The timeline's lanes of a Nightcap Recording's Tracks; off, none is read either. */
  trackLanes: boolean;
  /** The timeline tracks hidden with their eye: a thin line each. */
  hiddenTracks: readonly TrackId[];
  momentsFilter: MomentsFilter;
  momentsSort: MomentsSort;
  highlightsSort: HighlightsSort;
  highlightsShowIgnored: boolean;
  /** Preview volume, 0–1 on the slider (the video gets its square). */
  volume: number;
  muted: boolean;
};

/** Not stored: a new start has the default again. */
type Session = {
  /**
   * Highlights or Moments. It alone decides what N, P, A and X mean and which shortcuts are listed first,
   * whatever the lower panel shows, and also while the right column is closed.
   */
  topTab: TopTab;
  /** To review only shows while Fireshare is connected. */
  jobsTab: JobsTab;
  /** The panel of the left column that floats over the rest, while the window has no room for the column. */
  floating: "library" | "jobs" | null;
  /** Export was unfolded in a window too low for it, until the window has been larger. */
  exportUnfolded: boolean;
};

export type UiValues = Prefs & Session;

type UiState = UiValues & {
  set: (patch: Partial<UiValues>) => void;
  toggleGame: (appId: string) => void;
};

const KEY = "ui.v2";
/** Until v0.11. Never written, so that going back to such a version works. */
const OLD_KEY = "ui";

const DEFAULTS: Prefs = {
  theme: "system",
  libraryOpen: true,
  jobsOpen: true,
  jobsHeight: 190,
  leftWidth: 264,
  rightWidth: 344,
  draggedColumns: null,
  rightOpen: true,
  bottomTab: "export",
  exportHeight: 296,
  exportFolded: false,
  timelineHeight: 315,
  transcriptShare: 0.46,
  clipLaneHeight: null,
  lastSessionId: null,
  collapsedGames: [],
  kindFilter: "all",
  hideShort: true,
  detectionOpen: false,
  loudnessLane: false,
  trackLanes: true,
  hiddenTracks: [],
  momentsFilter: "all",
  momentsSort: "rank",
  highlightsSort: "time",
  highlightsShowIgnored: false,
  volume: 1,
  muted: false,
};

/** What a first start takes over from the old key. Not the sizes: everyone starts with the new defaults. */
const TAKEN_OVER = [
  "theme",
  "volume",
  "muted",
  "lastSessionId",
  "collapsedGames",
  "kindFilter",
  "hideShort",
  "momentsFilter",
  "momentsSort",
  "highlightsSort",
  "highlightsShowIgnored",
  "detectionOpen",
  "loudnessLane",
] as const satisfies (keyof Prefs)[];

/** What v0.15 and earlier kept under a shortcut's 64-bit id goes under its appid. */
function load(): Prefs {
  const prefs = read();
  return { ...prefs, collapsedGames: [...new Set(prefs.collapsedGames.map(settingsAppId))] };
}

function read(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
    const old = JSON.parse(localStorage.getItem(OLD_KEY) ?? "{}") as Partial<Prefs>;
    return { ...DEFAULTS, ...Object.fromEntries(TAKEN_OVER.filter((k) => k in old).map((k) => [k, old[k]])) };
  } catch {
    return DEFAULTS;
  }
}

function save(s: Prefs) {
  const prefs = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof Prefs]]));
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Not important: the defaults come back next time.
  }
}

export const useUi = create<UiState>((set) => ({
  ...load(),
  topTab: "highlights",
  jobsTab: "jobs",
  floating: null,
  exportUnfolded: false,
  set: (patch) => set(patch),
  toggleGame: (appId) =>
    set((s) => {
      const game = settingsAppId(appId);
      return {
        collapsedGames: s.collapsedGames.includes(game)
          ? s.collapsedGames.filter((a) => a !== game)
          : [...s.collapsedGames, game],
      };
    }),
}));

// At once, so that the old key is read only by the first start.
save(useUi.getState());
useUi.subscribe(save);

const themeListeners = new Set<() => void>();

/**
 * Keeps `data-theme` on <html> at the theme on screen, "dark" or "light": the chosen one, or the
 * system's, which can change while the app runs. Called once, before the first render.
 */
export function followTheme() {
  const system = window.matchMedia("(prefers-color-scheme: light)");
  const show = () => {
    const { theme } = useUi.getState();
    const shown = theme === "system" ? (system.matches ? "light" : "dark") : theme;
    const { dataset } = document.documentElement;
    if (dataset.theme === shown) return;
    dataset.theme = shown;
    for (const listener of themeListeners) listener();
  };
  show();
  system.addEventListener("change", show);
  useUi.subscribe(show);
}

/** Calls `redraw` after the theme on screen has changed. For canvases, which read their colours when they draw. */
export function onThemeChange(redraw: () => void): () => void {
  themeListeners.add(redraw);
  return () => void themeListeners.delete(redraw);
}
