import { create } from "zustand";
import type { ListSort } from "../lib/gagList";

export type Theme = "system" | "dark" | "light";
export type InspectorTab = "moments" | "highlights" | "export" | "info";
export type KindFilter = "all" | "background" | "clip";
export type MomentsFilter = "all" | "loud" | "markers";
export type MomentsSort = "rank" | "time";
export type HighlightsSort = ListSort;

/** Layout and view preferences of this machine. Kept in `localStorage`; the defaults must work without it. */
type Prefs = {
  theme: Theme;
  libraryWidth: number;
  libraryCollapsed: boolean;
  inspectorWidth: number;
  timelineHeight: number;
  /** The clip editor's Speakers lane; `null` until the user drags its splitter (it then fits its rows). */
  clipLaneHeight: number | null;
  inspectorTab: InspectorTab;
  lastSessionId: string | null;
  /** App ids of the collapsed game groups in the library. */
  collapsedGames: string[];
  kindFilter: KindFilter;
  /** Leave background recordings under 1 minute out of the library. */
  hideShort: boolean;
  detectionOpen: boolean;
  loudnessLane: boolean;
  momentsFilter: MomentsFilter;
  momentsSort: MomentsSort;
  highlightsSort: HighlightsSort;
  highlightsShowIgnored: boolean;
  /** Preview volume, 0–1 on the slider (the video gets its square). */
  volume: number;
  muted: boolean;
};

type UiState = Prefs & {
  set: (patch: Partial<Prefs>) => void;
  toggleGame: (appId: string) => void;
};

export const LIMITS = {
  libraryWidth: [220, 480],
  inspectorWidth: [300, 560],
  timelineHeight: [170, 640],
  clipLaneHeight: [120, 900],
} as const;

const KEY = "ui";

const DEFAULTS: Prefs = {
  theme: "system",
  libraryWidth: 300,
  libraryCollapsed: false,
  inspectorWidth: 360,
  timelineHeight: 270,
  clipLaneHeight: null,
  inspectorTab: "moments",
  lastSessionId: null,
  collapsedGames: [],
  kindFilter: "all",
  hideShort: true,
  detectionOpen: false,
  loudnessLane: false,
  momentsFilter: "all",
  momentsSort: "rank",
  highlightsSort: "time",
  highlightsShowIgnored: false,
  volume: 1,
  muted: false,
};

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
    // The flags of M6, so an update keeps them.
    return {
      ...DEFAULTS,
      detectionOpen: localStorage.getItem("spikeTuningOpen") === "1",
      loudnessLane: localStorage.getItem("loudnessLane") === "1",
    };
  } catch {
    return DEFAULTS;
  }
}

export const useUi = create<UiState>((set) => ({
  ...load(),
  set: (patch) => set(patch),
  toggleGame: (appId) =>
    set((s) => ({
      collapsedGames: s.collapsedGames.includes(appId)
        ? s.collapsedGames.filter((a) => a !== appId)
        : [...s.collapsedGames, appId],
    })),
}));

useUi.subscribe((s) => {
  const prefs = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof Prefs]]));
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Not important: the defaults come back next time.
  }
});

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
