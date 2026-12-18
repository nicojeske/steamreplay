import { useMemo, useState } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import { queueOf, type QueueEntry } from "../../lib/reviewState";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { openInFireshare, openQueueEntry } from "../../state/reviewQueue";
import { refreshReviewStates, useReviewStates } from "../../state/reviewStates";
import { Badge } from "../ui/misc";

/** The clips waiting for a transcript review, with a count that follows the polled states. Hidden when there is nothing to show. */
export function ReviewQueue() {
  const [open, setOpen] = useState(false);
  const server = useFireshare((s) => (isConfigured(s.config) ? (s.config?.url ?? null) : null));
  const states = useReviewStates((s) => s.states);
  const uploads = useReviewStates((s) => s.uploads);
  const { awaiting, failed } = useMemo(() => queueOf(uploads, states, server), [uploads, states, server]);

  if (awaiting.length === 0 && failed.length === 0) return null;

  const toggle = () => {
    // Opening reads the states once, so the list is current.
    if (!open) void refreshReviewStates();
    setOpen(!open);
  };

  return (
    <section className="review-queue" aria-label="To review">
      <button type="button" className="game-header" aria-expanded={open} onClick={toggle}>
        <ChevronDown size={14} className="chevron" aria-hidden />
        <span className="game-name truncate">To review</span>
        {awaiting.length > 0 && (
          <span aria-label={`${awaiting.length} awaiting review`}>
            <Badge tone="warn">{awaiting.length}</Badge>
          </span>
        )}
      </button>
      {open && (
        <div className="review-queue-body">
          {awaiting.length > 0 && <QueueGroup title="Awaiting review" entries={awaiting} />}
          {failed.length > 0 && <QueueGroup title="Transcription failed" entries={failed} failed />}
        </div>
      )}
    </section>
  );
}

function QueueGroup({ title, entries, failed = false }: { title: string; entries: QueueEntry[]; failed?: boolean }) {
  return (
    <div className="review-queue-group">
      <h4 className="subheading">{title}</h4>
      <ul>
        {entries.map((e) => (
          <li key={e.videoId} className="review-queue-entry">
            {/* A failed clip has no transcript to review; one whose file is gone cannot be edited here. */}
            {failed || !e.exists ? (
              <>
                <span className="truncate" title={e.title}>{e.title}</span>
                <button type="button" className="review-queue-open" onClick={() => openInFireshare(e)}>
                  <ExternalLink size={13} aria-hidden /> Open in Fireshare
                </button>
              </>
            ) : (
              <button type="button" className="review-queue-open review-queue-main" onClick={() => openQueueEntry(e)}>
                <span className="truncate" title={e.title}>{e.title}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
