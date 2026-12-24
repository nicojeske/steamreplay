import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { JobList as Jobs } from "../../lib/jobList";
import { useConnectedServer } from "../../state/fireshare";
import { clearFinishedJobs, loadRecentExports, useJobList, useLoadRecentExports } from "../../state/jobs";
import { useRecentExports } from "../../state/recentExports";
import { useReviewQueue } from "../../state/reviewStates";
import { useUi, type JobsTab } from "../../state/ui";
import { Panel, type PanelTab } from "../frame/Panel";
import { Button } from "../ui/Button";
import { LoadFailedLine } from "../ui/states";
import { JobRow } from "./JobRow";
import { ReviewList } from "./ReviewList";

/** What the app makes or sends and, while Fireshare is connected, the clips waiting for a review. */
export function JobsPanel({ height, actions, className }: { height?: number; actions?: ReactNode; className?: string }) {
  const jobs = useJobList();
  useLoadRecentExports();
  const connected = useConnectedServer() !== null;
  const { awaiting } = useReviewQueue();
  const tab = useUi((s) => s.jobsTab);
  const items: PanelTab<JobsTab>[] = [{ value: "jobs", label: "Jobs", count: jobs.active.length || undefined, content: <JobList {...jobs} /> }];
  if (connected) items.push({ value: "review", label: "To review", count: awaiting.length || undefined, content: <ReviewList /> });
  return (
    <Panel
      label="Jobs"
      height={height}
      actions={actions}
      className={className}
      tabs={{ value: connected ? tab : "jobs", onChange: (jobsTab) => useUi.getState().set({ jobsTab }), items }}
    />
  );
}

/** What is under way, then what has finished. */
function JobList({ active, finished }: Jobs) {
  const error = useRecentExports((s) => s.error);
  return (
    <div className="jobs">
      {error !== null && <LoadFailedLine title="Earlier exports could not be read" message={error} onRetry={() => void loadRecentExports()} />}
      {error === null && active.length === 0 && finished.length === 0 && <p className="muted jobs-empty">No jobs yet. Exports and uploads show up here.</p>}
      {active.length > 0 && (
        <ul className="job-list" aria-label="Waiting and running">
          {active.map((e) => (
            <JobRow key={e.key} entry={e} />
          ))}
        </ul>
      )}
      {finished.length > 0 && (
        <section aria-label="Finished">
          <header className="jobs-head">
            <h3>Finished</h3>
            <span className="spacer" />
            <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => void clearFinishedJobs()} title="Takes them off this list; the files stay">
              Clear finished
            </Button>
          </header>
          <ul className="job-list">
            {finished.map((e) => (
              <JobRow key={e.key} entry={e} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
