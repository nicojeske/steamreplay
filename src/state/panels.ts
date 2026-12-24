// Opens, closes and switches the panels of the window. Their sizes and what is stored of them are in `ui.ts`.

import { useUi, type BottomTab, type TopTab } from "./ui";

/** What the right column can show: one tab of its upper panel and one of its lower panel. */
export type RightPanel = TopTab | BottomTab;

const isTopTab = (panel: RightPanel): panel is TopTab => panel === "highlights" || panel === "moments";

type Ui = ReturnType<typeof useUi.getState>;

/** The parts of the right column in sight; `hasMedia`: an empty recording only has Info. */
export function shownPanels(ui: Pick<Ui, "rightOpen" | "topTab" | "bottomTab" | "exportFolded">, hasMedia: boolean): RightPanel[] {
  if (!ui.rightOpen) return [];
  if (!hasMedia) return ["info"];
  return ui.exportFolded ? [ui.topTab] : [ui.topTab, ui.bottomTab];
}

/** Brings `panel` in sight: opens the right column, switches to it and unfolds it. */
export function openPanel(panel: RightPanel) {
  useUi.getState().set({ rightOpen: true, ...(isTopTab(panel) ? { topTab: panel } : { bottomTab: panel, exportFolded: false }) });
}

/** An icon of the right rail: opens its panel, or closes the column if that panel is in sight. */
export function toggleRightPanel(panel: RightPanel, hasMedia = true) {
  if (shownPanels(useUi.getState(), hasMedia).includes(panel)) useUi.getState().set({ rightOpen: false });
  else openPanel(panel);
}

export function toggleLibrary() {
  useUi.getState().set({ libraryOpen: !useUi.getState().libraryOpen });
}

export function toggleJobs() {
  useUi.getState().set({ jobsOpen: !useUi.getState().jobsOpen });
}

/** Brings the list of jobs in sight: shows the panel if it is hidden, and switches to its tab. */
export function openJobs() {
  useUi.getState().set({ jobsOpen: true, jobsTab: "jobs" });
}
