// The panels as they fit into the window now: `lib/windowFit.ts` with the window's size, what is open and the stored layout.

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { fitWindow, type Fit, type Screen } from "../lib/windowFit";
import { useClipEditor } from "./clipEditor";
import { useRecordings, type OpenRecording } from "./recordings";
import { useUi } from "./ui";

/** The page's size; `followWindow` keeps it. */
const useWindowSize = create<{ width: number; height: number }>(() => ({ width: 1440, height: 900 }));

const screenOf = (clipOpen: boolean, recording: OpenRecording | null): Screen => {
  if (clipOpen) return "clip";
  return recording === null || recording.kind === "failed" ? "none" : "recording";
};

export function useFit(): Fit {
  const size = useWindowSize();
  const clipOpen = useClipEditor((s) => s.entry !== null);
  const recording = useRecordings((s) => s.recording);
  const layout = useUi(
    useShallow((s) => ({
      libraryOpen: s.libraryOpen,
      jobsOpen: s.jobsOpen,
      leftWidth: s.leftWidth,
      rightWidth: s.rightWidth,
      rightOpen: s.rightOpen,
      draggedColumns: s.draggedColumns,
      jobsHeight: s.jobsHeight,
      exportHeight: s.exportHeight,
      exportFolded: s.exportFolded,
      timelineHeight: s.timelineHeight,
      floating: s.floating,
      exportUnfolded: s.exportUnfolded,
    })),
  );
  return fitWindow(size, screenOf(clipOpen, recording), layout);
}

/** The same outside of a component. */
export function currentFit(): Fit {
  return fitWindow(useWindowSize.getState(), screenOf(useClipEditor.getState().entry !== null, useRecordings.getState().recording), useUi.getState());
}

/** Keeps the fit at the window's size. Called once, before the first render. */
export function followWindow() {
  const measure = () => {
    useWindowSize.setState({ width: window.innerWidth, height: window.innerHeight });
    // With room for Export again, the next small window folds it again.
    if (useUi.getState().exportUnfolded && !currentFit().exportCrowded) useUi.getState().set({ exportUnfolded: false });
  };
  measure();
  window.addEventListener("resize", measure);
}
