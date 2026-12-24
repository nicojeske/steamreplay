import { useEffect, useRef } from "react";
import { CircleAlert, ExternalLink, FileX, ListChecks } from "lucide-react";
import type { QueueEntry } from "../../lib/reviewState";
import { useClipEditor } from "../../state/clipEditor";
import { openInFireshare, openQueueEntry } from "../../state/reviewQueue";
import { refreshReviewStates, useReviewQueue, useReviewStates } from "../../state/reviewStates";
import { IconButton } from "../ui/Button";
import { LoadFailedLine } from "../ui/states";

/** The clips waiting for a transcript review, and those Fireshare could not transcribe. */
export function ReviewList() {
  const { awaiting, failed } = useReviewQueue();
  const error = useReviewStates((s) => s.error);
  // Opening the list reads the states once, so it is current.
  useEffect(() => void refreshReviewStates(), []);
  return (
    <div className="jobs">
      {error !== null && <LoadFailedLine title="Clips to review could not be read" message={error} onRetry={() => void refreshReviewStates()} />}
      {error === null && awaiting.length === 0 && failed.length === 0 && <p className="muted jobs-empty">Nothing to review</p>}
      {awaiting.length > 0 && <Group title="Awaiting review" entries={awaiting} />}
      {failed.length > 0 && <Group title="Transcription failed" entries={failed} failed />}
    </div>
  );
}

function Group({ title, entries, failed = false }: { title: string; entries: QueueEntry[]; failed?: boolean }) {
  const openId = useClipEditor((s) => s.entry?.videoId);
  const openRow = useRef<HTMLLIElement>(null);
  // Next clip may open one further down.
  useEffect(() => openRow.current?.scrollIntoView({ block: "nearest" }), [openId]);
  const look = (e: QueueEntry) => `review-row ${e.videoId === openId ? "selected" : ""}`;
  return (
    <section aria-label={title}>
      <header className="jobs-head">
        <h3>{title}</h3>
      </header>
      <ul className="review-list">
        {entries.map((e) => (
          <li key={e.videoId} ref={e.videoId === openId ? openRow : undefined} aria-current={e.videoId === openId || undefined}>
            {/* A failed clip has no transcript to review; one whose file is gone cannot be edited here. */}
            {failed || !e.exists ? (
              <div className={look(e)}>
                {failed ? <CircleAlert size={14} className="danger" aria-hidden /> : <FileX size={14} aria-hidden />}
                <span className="truncate" title={failed ? e.title : `${e.title}\nThe file is gone or its drive is not connected`}>
                  {e.title}
                </span>
                <IconButton label="Open in Fireshare" size="sm" icon={<ExternalLink size={13} />} onClick={() => openInFireshare(e)} />
              </div>
            ) : (
              <button type="button" className={look(e)} title={e.title} onClick={() => openQueueEntry(e)}>
                <ListChecks size={14} aria-hidden />
                <span className="truncate">{e.title}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
