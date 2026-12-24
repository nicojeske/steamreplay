// Opens, closes and switches the panels of the window. What is stored of them is in `ui.ts`, and what of
// it fits into the window in `windowFit.ts`.

import { useUi, type BottomTab, type TopTab } from "./ui";
import { currentFit } from "./windowFit";

/** What the right column can show: one tab of its upper panel and one of its lower panel. */
export type RightPanel = TopTab | BottomTab;

const isTopTab = (panel: RightPanel): panel is TopTab => panel === "highlights" || panel === "moments";

type Ui = ReturnType<typeof useUi.getState>;

/** The parts of the right column in sight, `exportFolded` as the window has it; `hasMedia`: an empty recording only has Info. */
export function shownPanels(ui: Pick<Ui, "rightOpen" | "topTab" | "bottomTab" | "exportFolded">, hasMedia: boolean): RightPanel[] {
  if (!ui.rightOpen) return [];
  if (!hasMedia) return ["info"];
  return ui.exportFolded ? [ui.topTab] : [ui.topTab, ui.bottomTab];
}

/** Brings `panel` in sight: opens the right column, switches to it and unfolds it. */
export function openPanel(panel: RightPanel) {
  useUi.getState().set({ rightOpen: true, ...(isTopTab(panel) ? { topTab: panel } : { bottomTab: panel, ...unfolded() }) });
}

/** What unfolds Export. Where the window folds it, only until that has been larger: the stored fold stays. */
function unfolded(): Partial<Ui> {
  const { exportFolded, exportCrowded } = currentFit();
  if (!exportFolded) return {};
  return exportCrowded ? { exportUnfolded: true } : { exportFolded: false };
}

/** The arrow of the lower panel. */
export function toggleExportFold() {
  const { exportFolded, exportCrowded } = currentFit();
  if (exportFolded) useUi.getState().set(unfolded());
  else useUi.getState().set({ exportUnfolded: false, ...(!exportCrowded && { exportFolded: true }) });
}

/** An icon of the right rail: opens its panel, or closes the column if that panel is in sight. */
export function toggleRightPanel(panel: RightPanel, hasMedia = true) {
  const { exportFolded } = currentFit();
  if (shownPanels({ ...useUi.getState(), exportFolded }, hasMedia).includes(panel)) useUi.getState().set({ rightOpen: false });
  else openPanel(panel);
}

/** An icon of the left rail: shows or hides its panel, which floats over the rest where the left column has no room. */
export function toggleLeftPanel(panel: "library" | "jobs") {
  const { libraryOpen, jobsOpen, set } = useUi.getState();
  const { leftHasRoom, floating } = currentFit();
  if (!leftHasRoom) set({ floating: floating === panel ? null : panel });
  else set(panel === "library" ? { libraryOpen: !libraryOpen } : { jobsOpen: !jobsOpen });
}

export function closeFloating() {
  if (useUi.getState().floating) useUi.getState().set({ floating: null });
}

/** Brings the list of jobs in sight: shows the panel if it is hidden, and switches to its tab. */
export function openJobs() {
  useUi.getState().set({ jobsTab: "jobs", ...(currentFit().leftHasRoom ? { jobsOpen: true } : { floating: "jobs" }) });
}
