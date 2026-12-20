import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Check, ExternalLink, Redo2, RotateCcw, Undo2, VideoOff, X } from "lucide-react";
import type { ClipReview } from "../../bindings";
import {
  buildTurns,
  clashMessage,
  deleteWords,
  editWord,
  insertLine,
  moveBoundary,
  moveWord,
  moveWords,
  nextLabel,
  planRetime,
  RETIME,
  setEdge,
  speakerLabels,
  splitWords,
  type Clash,
  type RetimeMode,
  type Turn,
  type Word,
} from "../../lib/correctionModel";
import { laneHeightFit, laneLayout } from "../../lib/laneGeometry";
import type { QueueEntry } from "../../lib/reviewState";
import { closeClipEditor } from "../../state/clipEditor";
import { openInFireshare } from "../../state/reviewQueue";
import { LIMITS, useUi } from "../../state/ui";
import { Button, IconButton } from "../ui/Button";
import { Badge, Callout, EmptyState, Kbd, Spinner } from "../ui/misc";
import { Modal } from "../ui/Modal";
import { Splitter } from "../ui/Splitter";
import { Tip } from "../ui/Tooltip";
import { ClipStage } from "./ClipStage";
import { LaneViewButtons } from "./LaneViewButtons";
import { playSpan, seekClip, useClipPlayback } from "./playback";
import { SpeakerList } from "./SpeakerList";
import { personNames, speakerName, suggestionText } from "./speakers";
import { SpeakersLane, type Range } from "./SpeakersLane";
import { TranscriptPanel } from "./TranscriptPanel";
import { useClipReview, type ClipReviewEditor } from "./useClipReview";
import { useClipSource } from "./useClipSource";
import { useClipWaveform } from "./useClipWaveform";
import { useClipShortcuts } from "./useClipShortcuts";

/** How long a short message ("No more unsure words that way") shows. */
const FLASH_MS = 2200;

const SAVE_LABEL: Partial<Record<string, string>> = { pending: "Saving…", saving: "Saving…", saved: "Saved" };

const REVIEW_LABEL = { awaiting_review: "Awaiting review", reviewed: "Reviewed", skipped: "Skipped" } as const;

/**
 * The clip editor (variant C): the local clip file on the stage, the transcript panel beside it,
 * the Speakers lane below. Every edit autosaves as the clip's Correction on Fireshare. Keyed by the
 * clip in `App`.
 */
export function ClipEditor({ entry }: { entry: QueueEntry }) {
  const ed = useClipReview(entry.videoId);
  const { source, onUnplayable } = useClipSource(entry.clipPath);
  const waveform = useClipWaveform(entry.clipPath);
  const src = source.kind === "ready" ? source.src : null;
  const [range, setRange] = useState<Range | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const inspectorWidth = useUi((s) => s.inspectorWidth);
  const clipLaneHeight = useUi((s) => s.clipLaneHeight);
  const set = useUi((s) => s.set);
  const videoDuration = useClipPlayback((s) => s.duration);
  const rootRef = useRef<HTMLDivElement>(null);
  const editorHeight = useElementHeight(rootRef);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), FLASH_MS);
    return () => window.clearTimeout(t);
  }, [flash]);

  const doc = ed.doc;
  const words = useMemo(() => doc?.words ?? [], [doc]);
  const turns = useMemo(() => buildTurns(words), [words]);
  const labels = useMemo(() => (doc ? speakerLabels(doc) : []), [doc]);
  const personName = useMemo(() => personNames(ed.persons, ed.speakers), [ed.persons, ed.speakers]);
  const nameOf = useCallback((l: string) => (doc ? speakerName(doc, personName, l) : l), [doc, personName]);
  const suggestionOf = useCallback((l: string) => (doc ? suggestionText(doc, ed.suggestions, l) : null), [doc, ed.suggestions]);
  const laughter = useMemo(() => ed.ctx?.laughter ?? [], [ed.ctx]);
  const duration = Math.max(1, videoDuration, ed.ctx?.duration ?? 0, ...words.map((w) => w.end), ...laughter.map((l) => l.end));
  const selected = useMemo(() => {
    if (!range) return new Set<string>();
    return new Set(words.filter((w) => (w.start + w.end) / 2 >= range.a && (w.start + w.end) / 2 <= range.b).map((w) => w.id));
  }, [words, range]);

  const selectTurn = useCallback((tu: Turn) => {
    setRange({ a: tu.start, b: tu.end });
    seekClip(tu.start);
  }, []);
  const selectWord = useCallback((w: Word) => {
    setRange({ a: w.start, b: w.end });
    seekClip(w.start);
  }, []);
  const { apply } = ed;
  /** A relabel refused because one Speaker's words would overlap: says which and where. */
  const onClash = useCallback((c: Clash) => setFlash(clashMessage(c, nameOf)), [nameOf]);
  const onEdit = useCallback((id: string, text: string) => apply((d) => editWord(d, id, text)), [apply]);
  // A new line: label `null` is a new Speaker. Its words are `added`, so the lane marks them.
  const onInsertLine = useCallback(
    (label: string | null, text: string, from: number, to: number) => {
      if (apply((d) => insertLine(d, label ?? nextLabel(d), text, from, to))) seekClip(from);
    },
    [apply],
  );
  const onDeleteLine = useCallback((ids: string[]) => void apply((d) => deleteWords(d, ids)), [apply]);
  const onMoveTurn = useCallback(
    (tu: Turn, label: string | null) => {
      const ids = tu.words.map((w) => w.id);
      if (apply((d) => (label === null ? splitWords(d, ids, onClash) : moveWords(d, ids, label, onClash)))) {
        setFlash(`${ids.length} word(s) → ${label === null ? "a new Speaker" : nameOf(label)}`);
      }
    },
    [apply, nameOf, onClash],
  );
  // Retimes word `id` (MOVE: `t` is the new start; START / END: the new edge), clamped, as one undo
  // step. The word becomes the selection and its new span plays once (the drop audition). A drop that
  // changes nothing selects the word and seeks, like a click.
  const onRetime = useCallback(
    (id: string, mode: RetimeMode, t: number) => {
      const change = planRetime(words, id, mode, t, duration).find((c) => c.id === id);
      if (!change) {
        const w = words.find((u) => u.id === id);
        if (w) selectWord(w);
        return;
      }
      if (!apply((d) => (mode === RETIME.MOVE ? moveWord(d, id, t, duration) : setEdge(d, id, mode, t, duration)))) return;
      setRange({ a: change.start, b: change.end });
      playSpan(change.start, change.end);
    },
    [apply, words, duration, selectWord],
  );
  const onBoundary = useCallback(
    (before: Turn, after: Turn, at: number) => apply((d) => moveBoundary(d, before, after, at, onClash)),
    [apply, onClash],
  );

  // The lane's own height, apart from the recording timeline's: until the user drags it, every row fits.
  const laneMax = Math.min(LIMITS.clipLaneHeight[1], Math.round(editorHeight * 0.8));
  const laneHeight = Math.min(laneMax, Math.max(LIMITS.clipLaneHeight[0], clipLaneHeight ?? laneHeightFit(laneLayout(labels.length, { wave: waveform !== null }), editorHeight)));

  const reviewed = ed.review?.state === "reviewed";
  const editable = doc !== null && !ed.reviewBusy;

  /** Stores the last edit, then leaves. */
  const close = useCallback(() => {
    void ed.flushed().finally(() => closeClipEditor(entry.videoId));
  }, [ed, entry.videoId]);

  useClipShortcuts({ ed, src, words, labels, nameOf, selected, range, setRange, setFlash, onClash, reviewed, editable, close, duration });

  return (
    <div className="editor clip-editor" ref={rootRef} style={{ "--timeline-h": `${laneHeight}px` } as CSSProperties}>
      <div className="stage">
        {source.kind === "ready" ? (
          <ClipStage key={source.src} src={source.src} startAt={source.startAt} autoPlay={source.play} onUnplayable={onUnplayable} />
        ) : source.kind === "failed" ? (
          <EmptyState icon={<VideoOff size={28} />} title="Cannot play the clip here">
            <p className="muted">{source.message}</p>
            <Button icon={<ExternalLink size={14} />} onClick={() => openInFireshare(entry)}>
              Open in Fireshare
            </Button>
          </EmptyState>
        ) : (
          <div className="center-fill clip-stage-opening">
            <Spinner size={22} />
            {source.proxy && <span>This player cannot show the clip as recorded. Making a copy it can show…</span>}
          </div>
        )}
      </div>
      <Splitter
        axis="x"
        invert
        label="Resize the side panel"
        value={inspectorWidth}
        min={LIMITS.inspectorWidth[0]}
        max={LIMITS.inspectorWidth[1]}
        onChange={(v) => set({ inspectorWidth: v })}
      />
      <aside className="inspector clip-panel" aria-label="Transcript">
        <div className="tabs-list">
          <span className="tab" data-state="active">
            Transcript {doc && <span className="tab-count">{words.length}</span>}
          </span>
          <span className="spacer" />
          <div className="row clip-panel-actions">
            <IconButton label="Undo" shortcut="undoEdit" size="sm" icon={<Undo2 size={15} />} disabled={!ed.canUndo} onClick={ed.undo} />
            <IconButton label="Redo" shortcut="redoEdit" size="sm" icon={<Redo2 size={15} />} disabled={!ed.canRedo} onClick={ed.redo} />
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw size={14} />}
              disabled={!editable || !ed.save.correctionId}
              onClick={() => setConfirmRevert(true)}
              title="Delete the correction and start over from Scribe's transcript"
            >
              Revert to Scribe
            </Button>
            <IconButton label="Close the editor" shortcut="clipEscape" size="sm" icon={<X size={16} />} onClick={close} />
          </div>
        </div>
        <ReviewBar ed={ed} reviewed={reviewed} unsure={words.filter((w) => w.unsure).length} />
        <Notices ed={ed} />
        <div className="clip-panel-body">
          {ed.loadError ? null : !doc || !ed.ctx ? (
            <div className="center-fill">
              <Spinner size={20} />
            </div>
          ) : !ed.ctx.transcript ? (
            <EmptyState title="No transcript yet">
              <p className="muted">Fireshare has no transcript for this clip (yet). Scribe may still be working on it, or it failed.</p>
            </EmptyState>
          ) : (
            <>
              <SpeakerList
                doc={doc}
                labels={labels}
                persons={ed.persons}
                suggestions={ed.suggestions}
                isAddedInEditor={ed.isAddedInEditor}
                nameOf={nameOf}
                personName={personName}
                apply={apply}
                onClash={onClash}
              />
              <p className="faint transcript-hint">
                Click a word to edit it. Enter saves, an empty word is deleted, extra words are inserted after it. Esc cancels. A turn's Speaker menu moves the
                whole turn.
              </p>
              <TranscriptPanel
                words={words}
                turns={turns}
                nameOf={nameOf}
                suggestionOf={suggestionOf}
                selected={selected}
                labels={labels}
                editable={editable}
                onSelectTurn={selectTurn}
                onMoveTurn={onMoveTurn}
                onSeek={seekClip}
                onEdit={onEdit}
                clipStart={0}
                clipEnd={duration}
                onInsertLine={onInsertLine}
                onDeleteLine={onDeleteLine}
                onPlay={playSpan}
              />
            </>
          )}
        </div>
      </aside>
      <Splitter
        axis="y"
        invert
        label="Resize the Speakers lane"
        value={laneHeight}
        min={LIMITS.clipLaneHeight[0]}
        max={laneMax}
        onChange={(v) => set({ clipLaneHeight: v })}
      />
      <section className="timeline-panel" aria-label="Speakers lane">
        <div className="timeline-toolbar">
          <LaneViewButtons />
          <span className="toolbar-text muted">Speakers lane</span>
          <span className="toolbar-text faint">{selected.size ? `${selected.size} word(s) selected` : "Drag to select words"}</span>
          {/* What a key did, or why it did nothing; here, so the review bar never reflows. */}
          {flash && <span className="review-flash">{flash}</span>}
          <span className="spacer" />
          <span className="toolbar-text faint hide-narrow">
            <Kbd>1</Kbd>–<Kbd>9</Kbd> move to Speaker · <Kbd>N</Kbd> split · drag a word's edge to retime · <Kbd>Alt+←/→</Kbd> nudge · drag a boundary · click a turn to seek · <Kbd>J</Kbd>/<Kbd>K</Kbd> seek to unsure word ·{" "}
            <Kbd>Space</Kbd> play · <Kbd>Ctrl+Z</Kbd> undo · <Kbd>Ctrl+Shift+Z</Kbd> redo · <Kbd>R</Kbd> reviewed · <Kbd>Esc</Kbd> clear / close
          </span>
        </div>
        <div className="timeline-body sl-body">
          {doc && (
            <SpeakersLane
              words={words}
              turns={turns}
              labels={labels}
              nameOf={nameOf}
              suggestionOf={suggestionOf}
              selected={selected}
              range={range}
              onRange={setRange}
              onSelectTurn={selectTurn}
              onSelectWord={selectWord}
              onRetime={onRetime}
              onSeek={seekClip}
              onBoundary={onBoundary}
              duration={duration}
              laughter={laughter}
              waveform={waveform}
            />
          )}
        </div>
      </section>
      <Modal open={confirmRevert} onClose={() => setConfirmRevert(false)} title="Revert to Scribe?" className="confirm-modal">
        <p>This deletes the correction, every edit and Speaker name in it, and reopens the clip for review. Scribe's transcript is loaded again.</p>
        <div className="modal-actions">
          <Button onClick={() => setConfirmRevert(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmRevert(false);
              setRange(null);
              void ed.revert();
            }}
          >
            Revert
          </Button>
        </div>
      </Modal>
    </div>
  );
}

/** Review state, save state and Mark reviewed / Unmark. */
function ReviewBar({ ed, reviewed, unsure }: { ed: ClipReviewEditor; reviewed: boolean; unsure: number }) {
  const label = ed.review?.state ? REVIEW_LABEL[ed.review.state] : null;
  const saveLabel = SAVE_LABEL[ed.save.status];
  return (
    <div className="review-bar">
      {label && (
        <span title={reviewDetail(ed.review)}>
          <Badge tone={reviewed ? "clip" : "warn"}>{label}</Badge>
        </span>
      )}
      {ed.save.correctionId && <Badge tone="accent">Corrected</Badge>}
      {saveLabel && <span className="faint review-bar-text">{saveLabel}</span>}
      {ed.doc && <span className="muted review-bar-text">{unsure ? `${unsure} unsure` : "No unsure words"}</span>}
      <span className="spacer" />
      {ed.doc && (
        <Tip label={reviewed ? "Reopen this clip for review" : "Mark reviewed"} shortcut={reviewed ? undefined : "markReviewed"}>
          <Button
            size="sm"
            variant={reviewed ? "secondary" : "primary"}
            icon={ed.reviewBusy ? <Spinner size={14} /> : <Check size={14} />}
            disabled={ed.reviewBusy}
            onClick={() => void ed.setReviewed(!reviewed)}
          >
            {reviewed ? "Unmark reviewed" : "Mark reviewed"}
          </Button>
        </Tip>
      )}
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

function Notices({ ed }: { ed: ClipReviewEditor }) {
  if (!ed.notice && ed.save.status !== "error" && !ed.reviewError && !ed.loadError) return null;
  return (
    <div className="clip-notices">
      {ed.notice && (
        <Callout tone="warn">
          {ed.notice}{" "}
          <button type="button" className="link-button" onClick={ed.dismissNotice}>
            Dismiss
          </button>
        </Callout>
      )}
      {ed.save.status === "error" && <Callout tone="danger">Not saved: {ed.save.error}</Callout>}
      {ed.reviewError && <Callout tone="danger">{ed.reviewError}</Callout>}
      {ed.loadError && <Callout tone="danger">Could not load the transcript: {ed.loadError}</Callout>}
    </div>
  );
}

/** The element's height, kept current; the window's before the first measure. */
function useElementHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    setHeight(el.clientHeight);
    return () => observer.disconnect();
  }, [ref]);
  return height;
}
