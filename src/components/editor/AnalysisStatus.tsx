import type { MouseEvent } from "react";
import { AudioLines, CircleAlert, RotateCcw } from "lucide-react";
import { Button } from "../ui/Button";
import { ProgressBar } from "../ui/misc";
import type { Analysis } from "./useAnalysis";

/** In the Moments track instead of the waveform: how far the audio's analysis is, or why there is none. */
export function AnalysisStatus({ analysis: { status, cancel, retry } }: { analysis: Pick<Analysis, "status" | "cancel" | "retry"> }) {
  // A click on the track seeks, unless an item takes it.
  const take = (run: () => void) => (e: MouseEvent) => {
    e.preventDefault();
    run();
  };
  if (status.kind === "ready") return null;
  if (status.kind === "running") {
    return (
      <div className="analysis-status late">
        <AudioLines size={16} className="faint" aria-hidden />
        <span>Analysing audio…</span>
        <ProgressBar value={status.fraction} label="Analysis progress" />
        <Button size="sm" onClick={take(cancel)}>
          Cancel
        </Button>
      </div>
    );
  }
  const failed = status.kind === "failed";
  const text = failed ? `Analysis failed: ${status.message}` : "Analysis cancelled";
  return (
    <div className="analysis-status">
      {failed && <CircleAlert size={16} className="danger" aria-hidden />}
      <span className="truncate" title={text}>
        {text}
      </span>
      <Button size="sm" icon={<RotateCcw size={14} />} onClick={take(retry)}>
        Analyse again
      </Button>
    </div>
  );
}
