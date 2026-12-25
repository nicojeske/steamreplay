import { memo, useEffect, useRef, type ReactNode } from "react";
import { CircleAlert, ExternalLink, FileX, ListChecks, Users } from "lucide-react";
import { formatDuration } from "../../lib/format";
import { areReviewing, sameNames, type QueueEntry } from "../../lib/reviewQueue";
import { useClipEditor } from "../../state/clipEditor";
import { openInFireshare, openQueueEntry } from "../../state/reviewQueue";
import { keepPolling, refreshReviewStates, useReviewQueue, useReviewStates } from "../../state/reviewStates";
import { IconButton } from "../ui/Button";
import { Loading, LoadFailedLine } from "../ui/states";

/** The clips waiting for a transcript review, and those of this PC Fireshare could not transcribe. */
export function ReviewList() {
  const { groups, failed } = useReviewQueue();
  const error = useReviewStates((s) => s.error);
  const loaded = useReviewStates((s) => s.loaded);
  // An older Fireshare's list is this PC's uploads; with its queue a file that isn't here is the usual case.
  const older = useReviewStates((s) => s.waiting === null);
  const openId = useClipEditor((s) => s.entry?.videoId);
  const openingId = useClipEditor((s) => s.opening);
  // Others work on the same list: it is read when it opens, and again and again while it shows.
  useEffect(() => {
    void refreshReviewStates();
    return keepPolling();
  }, []);
  if (error === null && !loaded) return <Loading />;
  return (
    <div className="jobs">
      {error !== null && <LoadFailedLine title="Clips to review could not be read" message={error} onRetry={() => void refreshReviewStates()} />}
      {error === null && groups.length === 0 && failed.length === 0 && <p className="muted jobs-empty">Nothing to review</p>}
      {groups.map(({ title, entries }) => (
        <Group key={title} title={title}>
          {entries.map((e) => (
            <WaitingClip key={e.videoId} entry={e} open={e.videoId === openId} opening={e.videoId === openingId} fileGone={older && e.clipPath === null} />
          ))}
        </Group>
      ))}
      {failed.length > 0 && (
        <Group title="Transcription failed">
          {failed.map((e) => (
            <FailedClip key={e.videoId} entry={e} open={e.videoId === openId} />
          ))}
        </Group>
      )}
    </div>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title}>
    <header className="jobs-head">
      <h3>{title}</h3>
    </header>
    <ul className="review-list">{children}</ul>
  </section>
);

type RowProps = { entry: QueueEntry; open: boolean; opening?: boolean; fileGone?: boolean };

const look = (open: boolean) => `review-row ${open ? "selected" : ""}`;

/** Each read makes new entries, most of them with the same in them. */
const sameRow = (a: RowProps, b: RowProps) =>
  a.open === b.open && a.opening === b.opening && a.fileGone === b.fileGone && (Object.keys(a.entry) as (keyof QueueEntry)[]).every((k) => same(a.entry[k], b.entry[k]));
const same = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b) && sameNames(a as string[], b as string[]));

/** A click opens it. There can be hundreds, so only those that changed are drawn again. */
const WaitingClip = memo(function WaitingClip({ entry: { title, uploader, game, duration, edited, reviewing }, entry, open, opening, fileGone }: RowProps) {
  const row = useRef<HTMLLIElement>(null);
  // Next clip may open one further down.
  useEffect(() => {
    if (open) row.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const about = [uploader, game].filter(Boolean).join(" · ");
  const taken = reviewing.length > 0 && areReviewing(reviewing);
  const gone = fileGone && "The file is gone or its drive is not connected";
  return (
    <li ref={row} aria-current={open || undefined}>
      <button type="button" className={look(open)} aria-busy={opening} title={[title, about, edited && "Corrections were already saved", taken, gone].filter(Boolean).join("\n")} onClick={() => openQueueEntry(entry)}>
        {gone ? <FileX size={14} aria-hidden /> : <ListChecks size={14} aria-hidden />}
        <span className="review-main">
          <span className="truncate">{title}</span>
          {(about || edited) && (
            <span className="review-about">
              <span className="truncate">{about}</span>
              {edited && <em>edited</em>}
            </span>
          )}
          {taken && (
            <span className="review-taken">
              <Users size={12} aria-hidden />
              <span className="truncate">{taken}</span>
            </span>
          )}
        </span>
        {duration !== null && <span className="review-length num">{formatDuration(duration)}</span>}
      </button>
    </li>
  );
}, sameRow);

/** It has no transcript to review here. */
const FailedClip = ({ entry, open }: RowProps) => (
  <li aria-current={open || undefined}>
    <div className={look(open)}>
      <CircleAlert size={14} className="danger" aria-hidden />
      <span className="truncate" title={entry.title}>
        {entry.title}
      </span>
      <IconButton label="Open in Fireshare" size="sm" icon={<ExternalLink size={13} />} onClick={() => openInFireshare(entry)} />
    </div>
  </li>
);
