import { DropdownMenu } from "radix-ui";
import { ArrowLeft, Check, CheckCheck, ExternalLink, MoreHorizontal, Redo2, RotateCcw, SkipForward, Undo2 } from "lucide-react";
import type { ClipReview } from "../../bindings";
import { nextToReview, type QueueEntry } from "../../lib/reviewState";
import { shortcutKeys } from "../../lib/shortcuts";
import { openClipEditor } from "../../state/clipEditor";
import { whyNotReviewable } from "../../state/clipTranscript";
import { useConnectedServer } from "../../state/fireshare";
import { openInFireshare } from "../../state/reviewQueue";
import { useReviewQueue, useReviewStates } from "../../state/reviewStates";
import { Button, IconButton } from "../ui/Button";
import { Kbd, Spinner } from "../ui/misc";
import { Tip } from "../ui/Tooltip";
import type { ClipReviewEditor } from "./useClipReview";

const SAVE_LABEL: Partial<Record<string, string>> = { pending: "Saving…", saving: "Saving…", saved: "Saved" };

const REVIEW_LABEL = { awaiting_review: "Awaiting review", reviewed: "Reviewed", skipped: "Skipped" } as const;

type Props = {
  entry: QueueEntry;
  ed: ClipReviewEditor;
  reviewed: boolean;
  /** How many words Scribe was unsure about; `null` without a transcript. */
  unsure: number | null;
  /** The name of the recording the clip was cut from, if it is known. */
  cutFrom: string | null;
  /** The name of the recording that shows once the clip closes. */
  back: string | null;
  onClose: () => void;
  onRevert: () => void;
};

/** What counts for the clip as a whole: the way back, what it is, how its review stands, undo, and Mark reviewed. */
export function ClipBar({ entry, ed, reviewed, unsure, cutFrom, back, onClose, onRevert }: Props) {
  // This clip counts until it is reviewed, also before its state is read again.
  const left = useReviewQueue().awaiting.filter((e) => !reviewed || e.videoId !== entry.videoId).length;
  return (
    <section className="panel clip-bar" aria-label="Clip">
      <Tip label={back ? `Back to ${back}` : "Close the clip"} shortcut="clipEscape" side="bottom">
        <Button size="sm" icon={<ArrowLeft size={14} />} onClick={onClose}>
          {back ? "Recording" : "Close"}
        </Button>
      </Tip>
      <div className="clip-bar-title">
        <strong className="truncate" title={entry.title}>
          {entry.title}
        </strong>
        <span className="muted truncate">{["Clip", cutFrom, left > 0 ? `${left} left to review` : "nothing left to review"].filter(Boolean).join(" · ")}</span>
      </div>
      <State ed={ed} reviewed={reviewed} unsure={unsure} />
      <span className="toolbar-sep" />
      <IconButton label="Undo" shortcut="undoEdit" size="sm" tooltipSide="bottom" icon={<Undo2 size={15} />} disabled={!ed.canUndo} onClick={ed.undo} />
      <IconButton label="Redo" shortcut="redoEdit" size="sm" tooltipSide="bottom" icon={<Redo2 size={15} />} disabled={!ed.canRedo} onClick={ed.redo} />
      <More entry={entry} ed={ed} reviewed={reviewed} onRevert={onRevert} />
      {reviewed ? (
        <NextClip videoId={entry.videoId} left={left} busy={ed.reviewBusy} />
      ) : (
        whyNotReviewable(ed.transcript) === null && (
          <Button
            key="mark"
            size="sm"
            variant="primary"
            icon={ed.reviewBusy ? <Spinner size={14} /> : <Check size={14} />}
            disabled={ed.reviewBusy}
            onClick={() => void ed.setReviewed(true)}
          >
            Mark reviewed
            <Kbd>{shortcutKeys("markReviewed")}</Kbd>
          </Button>
        )
      )}
    </section>
  );
}

/** Review state, unsure words and whether everything is stored. */
function State({ ed, reviewed, unsure }: Pick<Props, "ed" | "reviewed" | "unsure">) {
  const review = ed.review?.state ? REVIEW_LABEL[ed.review.state] : null;
  const save = ed.save.error !== null ? "Not saved" : (SAVE_LABEL[ed.save.status] ?? (ed.save.correctionId ? "Saved" : null));
  return (
    <div className="clip-state">
      {review && (
        <strong className={reviewed ? "is-reviewed" : undefined} title={reviewDetail(ed.review)}>
          {reviewed && <Check size={13} aria-hidden />}
          {review}
        </strong>
      )}
      {unsure !== null && <span className={unsure > 0 ? "warn" : undefined}>{unsure > 0 ? `${unsure} unsure` : "No unsure words"}</span>}
      {save && <span className={ed.save.error !== null ? "danger" : undefined}>{save}</span>}
    </div>
  );
}

function reviewDetail(review: ClipReview | null): string | undefined {
  if (!review) return undefined;
  const who = review.by ? `by ${review.by}` : review.automatic ? "automatically" : null;
  const when = review.at ? new Date(review.at).toLocaleString() : null;
  const saved = review.savedAt ? `last saved ${review.savedBy ? `by ${review.savedBy}, ` : ""}${new Date(review.savedAt).toLocaleString()}` : null;
  return [who, when, saved].filter(Boolean).join(" · ") || undefined;
}

/** What is needed once in a while. */
function More({ entry, ed, reviewed, onRevert }: Pick<Props, "entry" | "ed" | "reviewed" | "onRevert">) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="btn btn-icon btn-ghost btn-sm" aria-label="More for this clip" title="More">
          <MoreHorizontal size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="popover menu" align="end" sideOffset={4} collisionPadding={8}>
          <DropdownMenu.Item className="menu-item" onSelect={() => openInFireshare(entry)}>
            <ExternalLink size={14} /> Open in Fireshare
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" disabled={!reviewed || ed.reviewBusy} onSelect={() => void ed.setReviewed(false)}>
            <Undo2 size={14} /> Unmark reviewed
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item danger"
            disabled={ed.doc === null || ed.reviewBusy || !ed.save.correctionId}
            title="Delete the correction and start over from Scribe's transcript"
            onSelect={onRevert}
          >
            <RotateCcw size={14} /> Revert to Scribe…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** The main button of a reviewed clip: opens the next one of To review, if one is left whose file is here. */
function NextClip({ videoId, left, busy }: { videoId: string; left: number; busy: boolean }) {
  const server = useConnectedServer();
  const uploads = useReviewStates((s) => s.uploads);
  const states = useReviewStates((s) => s.states);
  const next = nextToReview(uploads, states, server, videoId);
  if (!next) {
    return (
      <Button key="done" size="sm" icon={<CheckCheck size={14} />} title={left > 0 ? "The files of the clips left are gone; review those in Fireshare" : undefined} disabled>
        {left > 0 ? "No next clip" : "All reviewed"}
      </Button>
    );
  }
  // Its own key, so it does not take over the focus of the button before it.
  return (
    <Button key="next" size="sm" variant="primary" icon={<SkipForward size={14} />} disabled={busy} title={next.title} onClick={() => void openClipEditor(next)}>
      Next clip
    </Button>
  );
}
