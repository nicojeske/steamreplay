import type { ReactNode } from "react";
import { AudioWaveform, CircleAlert, Cloud, CloudAlert, CloudOff, Laugh } from "lucide-react";
import { formatPercent } from "../../lib/format";
import { useAnalysisProgress } from "../../state/analysis";
import { fireshareStatus, useFireshare, type FireshareStatus } from "../../state/fireshare";
import { useJobList } from "../../state/jobs";
import { openJobs, openPanel } from "../../state/panels";
import { ProgressBar, Spinner } from "../ui/misc";

const FIRESHARE: Record<FireshareStatus, { icon: ReactNode; text: string }> = {
  connected: { icon: <Cloud size={13} className="statusbar-ok" />, text: "Fireshare connected" },
  notConnected: { icon: <CloudOff size={13} />, text: "Fireshare not connected" },
  unreachable: { icon: <CloudAlert size={13} className="danger" />, text: "Fireshare not reachable" },
  serverError: { icon: <CloudAlert size={13} className="danger" />, text: "Fireshare had an error" },
  rejected: { icon: <CloudAlert size={13} className="danger" />, text: "Fireshare rejected the token" },
};

/** The line at the bottom of the window. A click on an item leads to the place that has more. */
export function StatusBar() {
  return (
    <footer className="statusbar" aria-label="Status">
      <Fireshare />
      <Analysis />
      <span className="spacer" />
      <Jobs />
    </footer>
  );
}

function Fireshare() {
  const loaded = useFireshare((s) => s.config !== null);
  const { icon, text } = FIRESHARE[useFireshare(fireshareStatus)];
  if (!loaded) return null;
  return (
    <button type="button" title="Open the Fireshare settings" onClick={() => useFireshare.getState().openSettings()}>
      {icon}
      {text}
    </button>
  );
}

/** How far the open recording's analysis is, which is why moments may still be missing. */
function Analysis() {
  const progress = useAnalysisProgress((s) => s.progress);
  if (!progress) return null;
  const laughs = progress.step === "laughs";
  return (
    <button type="button" className="late" title="Show the moments" onClick={() => openPanel("moments")}>
      {laughs ? <Laugh size={13} /> : <AudioWaveform size={13} />}
      {laughs ? "Finding laughs" : "Analysing audio"}
      {progress.fraction !== null && <span className="num statusbar-percent">{formatPercent(progress.fraction)}</span>}
    </button>
  );
}

function Jobs() {
  const { active, running, waiting, failed } = useJobList();
  const job = running > 0 ? active[0] : null;
  const others = [running > 1 && `${running - 1} more running`, waiting > 0 && `${waiting} waiting`].filter(Boolean).join(" · ");
  return (
    <>
      {failed > 0 && (
        <button type="button" className="statusbar-failed" title="Show the jobs" onClick={openJobs}>
          <CircleAlert size={13} className="danger" />
          {failed} failed
        </button>
      )}
      {active.length > 0 && (
        <button type="button" title="Show the jobs" onClick={openJobs}>
          {job && (
            <>
              <Spinner size={12} />
              <span className="truncate">{job.title}</span>
              <span className="num statusbar-percent">{formatPercent(job.fraction)}</span>
              <ProgressBar value={job.fraction} label={`Progress of ${job.title}`} />
            </>
          )}
          {others && <span>{others}</span>}
        </button>
      )}
    </>
  );
}
