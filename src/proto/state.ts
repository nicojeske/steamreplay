// PROTOTYPE (#141), throwaway. Which layout is on, which panels are open and how big they are. In memory only.
import { create } from "zustand";
import { useProto } from "../components/editor/proto/state";
import { useUi } from "../state/ui";

export type LayoutKey = "A" | "B" | "C" | "today";
export const LAYOUTS: { key: LayoutKey; name: string }[] = [
  { key: "A", name: "Like the reference" },
  { key: "B", name: "Highlights and Export side by side" },
  { key: "C", name: "Highlights first, library tucked away" },
  { key: "today", name: "Today's layout" },
];

export type SideTab = "moments" | "info" | "jobs";
export type JobsTab = "jobs" | "review";

type State = {
  layout: LayoutKey;
  /** Highlight rows without the reason, until selected. */
  shortRows: boolean;
  // A
  aLibrary: boolean;
  aJobs: boolean;
  aRight: boolean;
  // B
  bLeft: "library" | JobsTab | null;
  bRight: boolean;
  bTop: "highlights" | "moments";
  bBottom: "export" | "info";
  // C
  cLibrary: boolean;
  cHighlights: boolean;
  cSide: SideTab | null;
  jobsTab: JobsTab;
  // Sizes
  left: number;
  right: number;
  jobsH: number;
  exportH: number;
  timelineH: number;
  highlightsW: number;
  sideW: number;
};

const fromUrl = new URLSearchParams(location.search).get("layout") as LayoutKey | null;

export const useLayout = create<State>(() => ({
  layout: LAYOUTS.some((l) => l.key === fromUrl) ? fromUrl! : "A",
  shortRows: true,
  aLibrary: true,
  aJobs: true,
  aRight: true,
  bLeft: "library",
  bRight: true,
  bTop: "highlights",
  bBottom: "export",
  cLibrary: false,
  cHighlights: true,
  cSide: null,
  jobsTab: "jobs",
  left: 264,
  right: 344,
  jobsH: 250,
  exportH: 330,
  timelineH: 315,
  highlightsW: 344,
  sideW: 300,
}));

export const setLayoutState = useLayout.setState;

function apply(layout: LayoutKey) {
  if (layout === "today") delete document.documentElement.dataset.proto;
  else document.documentElement.dataset.proto = layout;
  useProto.setState({ variant: layout === "today" ? "today" : "E" });
}

export function setLayout(layout: LayoutKey) {
  history.replaceState(null, "", `?layout=${layout}`);
  setLayoutState({ layout });
  apply(layout);
}

useUi.getState().set({ theme: "dark", inspectorTab: "highlights" });
apply(useLayout.getState().layout);

/** Opens the Jobs panel on a tab, wherever the layout keeps it. */
export function openJobs(tab: JobsTab) {
  const { layout } = useLayout.getState();
  if (layout === "A") setLayoutState({ aJobs: true, jobsTab: tab });
  if (layout === "B") setLayoutState({ bLeft: tab, jobsTab: tab });
  if (layout === "C") setLayoutState({ cSide: "jobs", jobsTab: tab });
}

export function openMoments() {
  const { layout } = useLayout.getState();
  if (layout === "A") setLayoutState({ aRight: true });
  if (layout === "B") setLayoutState({ bRight: true, bTop: "moments" });
  if (layout === "C") setLayoutState({ cSide: "moments" });
  useUi.getState().set({ inspectorTab: "moments" });
}
