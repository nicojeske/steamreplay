// How far the analysis of the open recording is, for the status bar. The editor runs it.

import { useEffect } from "react";
import { create } from "zustand";
import type { Analysis } from "../components/editor/useAnalysis";

/** What is under way: the audio first, then the laughter search. `fraction` 0..1, `null` while unknown. */
export type AnalysisProgress = { step: "audio" | "laughs"; fraction: number | null };

/** `null`: nothing is being analysed, or no recording is open. */
export const useAnalysisProgress = create<{ progress: AnalysisProgress | null }>(() => ({ progress: null }));

export function progressOf({ status, laugh }: Pick<Analysis, "status" | "laugh">): AnalysisProgress | null {
  if (status.kind === "running") return { step: "audio", fraction: status.fraction };
  if (status.kind === "ready" && laugh.kind === "running") return { step: "laughs", fraction: laugh.fraction };
  return null;
}

/** Mounted with the open recording; `null` for an empty one, which has nothing to analyse. */
export function useReportAnalysis(analysis: Pick<Analysis, "status" | "laugh"> | null) {
  const status = analysis?.status;
  const laugh = analysis?.laugh;
  useEffect(() => {
    useAnalysisProgress.setState({ progress: status && laugh ? progressOf({ status, laugh }) : null });
  }, [status, laugh]);
  useEffect(() => () => useAnalysisProgress.setState({ progress: null }), []);
}
