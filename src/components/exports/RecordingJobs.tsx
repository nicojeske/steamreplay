import { clipOfJob, useExports } from "../../state/exports";
import { JobRow } from "./JobRow";

/** The jobs of this session for one recording, below the export form. */
export function RecordingJobs({ id }: { id: string }) {
  const jobs = useExports((s) => s.jobs);
  // Also the upload of a clip of this recording that was already exported.
  const own = jobs.filter((j) => clipOfJob(j)?.recording === id);
  if (own.length === 0) return null;
  return (
    <section className="export-section">
      <div className="section-label">This recording</div>
      <ul className="job-list">
        {own.reverse().map((j) => (
          <JobRow key={j.jobId} job={j} />
        ))}
      </ul>
    </section>
  );
}
