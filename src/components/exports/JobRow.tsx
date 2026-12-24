import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleSlash, Clock, RotateCcw, TriangleAlert, X } from "lucide-react";
import type { RecentEntry_Serialize as RecentEntry } from "../../bindings";
import { joinedLength } from "../../lib/cuts";
import { presetLabel } from "../../lib/exportPresets";
import { formatBytes, formatRelativeDate } from "../../lib/format";
import type { JobEntry } from "../../lib/jobList";
import { clipOfJob, type Job } from "../../state/exports";
import { defaultTitle } from "../../state/fireshare";
import type { FailedJob, GagJob, InFlight } from "../../state/highlights";
import { cancelJob, removeJob, retryJob } from "../../state/jobs";
import { FireshareActions } from "../fireshare/FireshareActions";
import { ReviewChip } from "../fireshare/ReviewChip";
import { PathActions } from "../PathActions";
import { IconButton } from "../ui/Button";
import { ProgressBar, Spinner } from "../ui/misc";

const ICONS: Record<JobEntry["state"], ReactNode> = {
  waiting: <Clock size={15} />,
  running: <Spinner size={15} />,
  done: <CircleCheck size={15} />,
  failed: <CircleAlert size={15} />,
  cancelled: <CircleSlash size={15} />,
};

/** One row of the Jobs panel: a job, or a recent export of an earlier session. */
export function JobRow({ entry }: { entry: JobEntry }) {
  const { state, title, source, missing } = entry;
  const link = linkOf(entry);
  const underWay = state === "running" || state === "waiting";
  const message = source.kind === "failed" ? source.job.message : source.kind === "queue" && source.job.status.kind === "failed" ? source.job.status.message : null;
  return (
    <li className={`job job-${state} ${missing ? "job-missing" : ""}`} title={missing ? `${entry.file}\nThe file is gone or its drive is not connected` : undefined}>
      <span className="job-icon" aria-hidden>
        {ICONS[state]}
      </span>
      <div className="job-main">
        <div className="job-title truncate" title={missing ? undefined : (entry.file ?? title)}>
          {title}
        </div>
        <div className="job-meta muted">
          <Meta entry={entry} />
          {/* Also for an export whose file is gone: the transcript lives on Fireshare. */}
          {link && <ReviewChip url={link} />}
        </div>
        {state === "running" && <ProgressBar value={entry.fraction} label={`Progress of ${title}`} />}
        {message && <div className="job-error danger">{message}</div>}
      </div>
      <span className="job-actions">
        {state === "failed" && <IconButton label="Retry" size="sm" icon={<RotateCcw size={14} />} onClick={() => retryJob(entry)} />}
        {(state === "done" || state === "cancelled") && !missing && <FileActions entry={entry} link={link} />}
        {underWay ? (
          <IconButton label="Cancel" size="sm" icon={<X size={14} />} onClick={() => cancelJob(entry)} />
        ) : (
          <IconButton label="Remove from the list" size="sm" icon={<X size={14} />} onClick={() => void removeJob(entry)} />
        )}
      </span>
    </li>
  );
}

/** The share link of a finished row's clip. */
function linkOf({ source }: JobEntry): string | null {
  if (source.kind === "recent") return source.clip.entry.fireshareUrl ?? null;
  if (source.kind !== "queue") return null;
  const { status } = source.job;
  return (status.kind === "done" ? status.upload?.url : null) ?? source.clip?.entry.fireshareUrl ?? null;
}

/** Upload or the link, Show in folder and Copy path. Nothing for a job without a file. */
function FileActions({ entry: { source, file }, link }: { entry: JobEntry; link: string | null }) {
  if (file === null) return null;
  let upload;
  if (source.kind === "queue") {
    const { job } = source;
    upload = { clip: clipOfJob(job), gameName: job.gameName, defaultTitle: job.defaultTitle };
  } else if (source.kind === "recent") {
    const { recording, entry: e } = source.clip;
    upload = {
      clip: { recording, segments: e.segments },
      gameName: e.gameName,
      defaultTitle: e.name ?? defaultTitle(e.gameName, new Date(e.finishedAt)),
    };
  }
  return (
    <>
      {upload && <FireshareActions path={file} url={link} {...upload} />}
      <PathActions path={file} />
    </>
  );
}

/** The second line: what kind of job it is and where it stands, or what is known of the finished clip. */
function Meta({ entry: { state, source, range } }: { entry: JobEntry }) {
  switch (source.kind) {
    case "recent":
      return <ClipMeta clip={source.clip} range={range} />;
    case "queue":
      return state === "done" ? <DoneMeta job={source.job} clip={source.clip} range={range} /> : queueMeta(source.job, range);
    case "highlight":
      return highlightMeta(source.job);
    case "gag":
      return gagMeta(source.job);
    case "failed":
      return failedMeta(source.job);
  }
}

const highlightMeta = ({ phase }: InFlight) => `Highlight · ${phase}…`;
const gagMeta = ({ phase }: GagJob) => `Gag video · ${phase}…`;

function failedMeta(job: FailedJob): string {
  if (job.kind === "approve") return "Highlight · not saved";
  if (job.kind === "upload") return "Highlight · not uploaded";
  return `Gag video · ${job.make ? "not made" : "not uploaded"}`;
}

function queueMeta({ export: spec, upload, label, status }: Job, range: string | null): string {
  const what = !spec ? "Upload" : `${upload ? "Export and upload" : "Export"} · ${label}`;
  const where =
    status.kind === "queued"
      ? "waiting"
      : status.kind === "running"
        ? status.phase === "export"
          ? "exporting…"
          : "uploading…"
        : status.kind === "cancelled"
          ? status.path !== undefined
            ? "upload cancelled"
            : "cancelled"
          : null;
  return [what, range, where].filter(Boolean).join(" · ");
}

/** Starts with the range, unless that is the title already. */
function ClipMeta({ clip: { entry: e }, range }: { clip: RecentEntry; range: string | null }) {
  return (
    <span className="num">
      {[
        range,
        `${joinedLength(e.segments).toFixed(1)} s`,
        formatBytes(e.sizeBytes),
        e.preset && presetLabel(e.preset),
        formatRelativeDate(e.finishedAt),
        e.fireshareUrl && "on Fireshare",
      ]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

/** Of a job of this session; the export's own details until the Clip ledger is read. */
function DoneMeta({ job: { status }, clip, range }: { job: Job; clip: RecentEntry | null; range: string | null }) {
  if (status.kind !== "done") return null;
  const { result, upload } = status;
  const known = [range, result && `${joinedLength(result.segments).toFixed(1)} s`, result && formatBytes(result.sizeBytes)].filter(Boolean);
  return (
    <>
      {clip ? <ClipMeta clip={clip} range={range} /> : known.length > 0 && <span className="num">{known.join(" · ")}</span>}
      {upload && !clip?.entry.fireshareUrl && `${clip || known.length > 0 ? " · " : ""}${upload.duplicate ? "already on Fireshare" : "on Fireshare"}`}
      {result?.fellBack && (
        <span className="warn" title="The hardware encoder failed (e.g. the GPU's session limit while Steam records)">
          {" "}
          · <TriangleAlert size={12} className="inline-icon" aria-hidden /> software fallback
        </span>
      )}
    </>
  );
}
