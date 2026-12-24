import { Trash2 } from "lucide-react";
import { clearFinishedJobs, useJobList, useLoadRecentExports } from "../../state/jobs";
import { Panel } from "../frame/Panel";
import { Button } from "../ui/Button";
import { JobRow } from "./JobRow";

/** Everything the app makes or sends: what is under way, then what has finished. */
export function JobsPanel({ height }: { height?: number }) {
  const { active, finished } = useJobList();
  useLoadRecentExports();
  return (
    <Panel label="Jobs" title="Jobs" height={height}>
      <div className="jobs">
        {active.length === 0 && finished.length === 0 && <p className="muted jobs-empty">No jobs yet. Exports and uploads show up here.</p>}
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
    </Panel>
  );
}
