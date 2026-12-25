import { DropdownMenu } from "radix-ui";
import { ArrowLeft, Check, CheckCheck, ExternalLink, MoreHorizontal, Redo2, RotateCcw, SkipForward, Undo2, Users } from "lucide-react";
import type { ClipReview } from "../../bindings";
import { areReviewing, leftToReview, nextClip, othersHaveTheRest, type QueueEntry } from "../../lib/reviewQueue";
import { useShortcut } from "../../lib/shortcuts";
import { openNextClip, useClipEditor } from "../../state/clipEditor";
import { whyNotReviewable } from "../../state/clipTranscript";
import { isElsewhere, useFireshare } from "../../state/fireshare";
import { openInFireshare } from "../../state/reviewQueue";
import { useReviewing } from "../../state/reviewing";
import { useReviewQueue, useReviewStates } from "../../state/reviewStates";
import { Button, IconButton } from "../ui/Button";
import { ShortcutKbd, Spinner } from "../ui/misc";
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
  const queue = useReviewQueue();
  const left = leftToReview(queue, entry, reviewed);
  // How many are left is only known from a list that was read, and it is the list of this clip's server.
  const listRead = useReviewStates((s) => s.listRead);
  const elsewhere = useFireshare((s) => isElsewhere(entry.url, s.config));
  const counted = listRead && !elsewhere;
  const others = useReviewing((s) => s.others);
  const joined = others.length > 0 && `${areReviewing(others)} it, too`;
  const opening = useClipEditor((s) => s.opening !== null);
  const next = nextClip(queue, entry);
  const canOpenNext = reviewed && next !== null && !ed.reviewBusy && !opening;
  // Taken also while there is no Next clip, so it never presses a button that has the focus.
  useShortcut("nextClip", () => {
    if (canOpenNext) void openNextClip();
  });
  const from = entry.own ? ["Clip", cutFrom] : [entry.uploader ? `Clip by ${entry.uploader}` : "Clip"];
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
        <span className="muted truncate">
          {joined && (
            <span className="warn" title={joined}>
              {joined} ·{" "}
            </span>
          )}
          {[...from, counted && (left > 0 ? `${left} left to review` : "nothing left to review")].filter(Boolean).join(" · ")}
        </span>
      </div>
      <State ed={ed} reviewed={reviewed} unsure={unsure} />
      <span className="toolbar-sep" />
      <IconButton label="Undo" shortcut="undoEdit" size="sm" tooltipSide="bottom" icon={<Undo2 size={15} />} disabled={!ed.canUndo} onClick={ed.undo} />
      <IconButton label="Redo" shortcut="redoEdit" size="sm" tooltipSide="bottom" icon={<Redo2 size={15} />} disabled={!ed.canRedo} onClick={ed.redo} />
      <More entry={entry} ed={ed} reviewed={reviewed} onRevert={onRevert} />
      {reviewed ? (
        <NextClip next={next} canOpen={canOpenNext} opening={opening} othersHaveRest={othersHaveTheRest(queue, entry)} listRead={listRead} />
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
            <ShortcutKbd id="markReviewed" />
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

/** The main button of a reviewed clip: opens the next one of To review nobody else has open, if one is left. */
function NextClip({ next, canOpen, opening, othersHaveRest, listRead }: { next: QueueEntry | null; canOpen: boolean; opening: boolean; othersHaveRest: boolean; listRead: boolean }) {
  if (othersHaveRest) {
    return (
      <Button key="taken" size="sm" icon={<Users size={14} />} disabled title="Someone else has each of the clips left to review open">
        Others have the rest
      </Button>
    );
  }
  if (!next && listRead) {
    return (
      <Button key="done" size="sm" icon={<CheckCheck size={14} />} disabled>
        All reviewed
      </Button>
    );
  }
  // Its own key, so it does not take over the focus of the button before it.
  return (
    <Button
      key="next"
      size="sm"
      variant="primary"
      icon={opening ? <Spinner size={14} /> : <SkipForward size={14} />}
      disabled={!canOpen}
      aria-busy={opening}
      title={next?.title}
      onClick={() => void openNextClip()}
    >
      Next clip
      <ShortcutKbd id="nextClip" />
    </Button>
  );
}
