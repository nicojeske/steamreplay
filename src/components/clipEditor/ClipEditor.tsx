import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Check, CheckCheck, CircleHelp, ExternalLink, Redo2, RotateCcw, SkipForward, Undo2, VideoOff, X } from "lucide-react";
import type { ClipReview } from "../../bindings";
import { buildTurns, everySpeakerNamed, speakerLabels } from "../../lib/correctionModel";
import { laneHeightFit, laneLayout } from "../../lib/laneGeometry";
import { nextToReview, type QueueEntry } from "../../lib/reviewState";
import { closeClipEditor, openClipEditor } from "../../state/clipEditor";
import { useConnectedServer } from "../../state/fireshare";
import { openShortcuts } from "../../state/shortcutsOverlay";
import { openInFireshare } from "../../state/reviewQueue";
import { useReviewStates } from "../../state/reviewStates";
import { LIMITS, useUi } from "../../state/ui";
import { Button, IconButton } from "../ui/Button";
import { Badge, Callout, EmptyState, Spinner } from "../ui/misc";
import { Modal } from "../ui/Modal";
import { Splitter } from "../ui/Splitter";
import { Tip } from "../ui/Tooltip";
import { ClipStage } from "./ClipStage";
import { LaneContextMenu } from "./LaneContextMenu";
import { LaneViewButtons } from "./LaneViewButtons";
import { playSpan, seekClip, useClipPlayback } from "./playback";
import { SpeakerList } from "./SpeakerList";
import { personNames, speakerName, suggestionText } from "./speakers";
import { SpeakersLane } from "./SpeakersLane";
import { TranscriptPanel } from "./TranscriptPanel";
import { useClipReview, type ClipReviewEditor } from "./useClipReview";
import { useClipSource } from "./useClipSource";
import { useClipWaveform } from "./useClipWaveform";
import { useClipSelection } from "./useClipSelection";
import { useClipShortcuts } from "./useClipShortcuts";
import { useLaneEditing } from "./useLaneEditing";
import { useLaneMenu } from "./useLaneMenu";

/** How long a short message ("No more unsure words that way") shows. */
const FLASH_MS = 2200;

export const SAVE_LABEL: Partial<Record<string, string>> = { pending: "Saving…", saving: "Saving…", saved: "Saved" };

export const REVIEW_LABEL = { awaiting_review: "Awaiting review", reviewed: "Reviewed", skipped: "Skipped" } as const;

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
  const editable = doc !== null && !ed.reviewBusy;
  const duration = Math.max(1, videoDuration, ed.ctx?.duration ?? 0, ...words.map((w) => w.end), ...laughter.map((l) => l.end));
  const selection = useClipSelection(words);
  const { selected, onRange } = selection;
  const editing = useLaneEditing({ ed, words, labels, nameOf, duration, setFlash, selection });
  const { apply } = ed;
  const { onClash } = editing;
  /** The word whose field is open in the transcript. */
  const [transcriptField, setTranscriptField] = useState<string | null>(null);
  /** Decided by the first transcript shown, and from then on only by the person. */
  const [speakersFolded, setSpeakersFolded] = useState<boolean | null>(null);
  if (speakersFolded === null && doc && ed.ctx?.transcript) setSpeakersFolded(everySpeakerNamed(doc));
  const laneMenu = useLaneMenu({ doc, words, labels, nameOf, editable, duration, setFlash, selection, editing });

  // The lane's own height, apart from the recording timeline's: until the user drags it, every row fits.
  const laneMax = Math.min(LIMITS.clipLaneHeight[1], Math.round(editorHeight * 0.8));
  const laneHeight = Math.min(laneMax, Math.max(LIMITS.clipLaneHeight[0], clipLaneHeight ?? laneHeightFit(laneLayout(labels.length, { wave: waveform !== null }), editorHeight)));

  const reviewed = ed.review?.state === "reviewed";
  const close = () => void closeClipEditor();

  useClipShortcuts({
    ed,
    src,
    words,
    labels,
    nameOf,
    selection,
    setFlash,
    onClash,
    reviewed,
    editable,
    close,
    duration,
    editWord: selection.inTranscript ? setTranscriptField : editing.editWordOnLane,
    deleteSelection: editing.deleteSelection,
  });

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
        <ReviewBar ed={ed} videoId={entry.videoId} reviewed={reviewed} unsure={words.filter((w) => w.unsure).length} />
        <Notices ed={ed} />
        <div className="clip-panel-body">
          {ed.loadError ? (
            <EmptyState title="Could not load the transcript">
              <p className="muted load-error" title={ed.loadError}>
                {ed.loadError}
              </p>
              <Button icon={<RotateCcw size={14} />} onClick={ed.retryLoad}>
                Retry
              </Button>
            </EmptyState>
          ) : !doc || !ed.ctx ? (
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
                folded={speakersFolded ?? false}
                onFold={setSpeakersFolded}
              />
              <TranscriptPanel
                words={words}
                turns={turns}
                nameOf={nameOf}
                suggestionOf={suggestionOf}
                selected={selected}
                labels={labels}
                editable={editable}
                onSelectTurn={selection.onSelectTurn}
                onSelectWord={(w) => selection.onSelectWord(w, true)}
                editing={transcriptField}
                setEditing={setTranscriptField}
                onMoveTurn={editing.onMoveTurn}
                onSeek={seekClip}
                onEdit={editing.onEdit}
                clipEnd={duration}
                onInsertLine={editing.onInsertLine}
                onDeleteLine={editing.onDeleteLine}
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
          <span className="toolbar-text faint">{selected.size ? `${selected.size} word(s) selected` : "Drag on the ruler to select words"}</span>
          {/* What a key did, or why it did nothing; here, so the review bar never reflows. */}
          {flash && <span className="review-flash">{flash}</span>}
          <span className="spacer" />
          <IconButton label="Keyboard shortcuts" shortcut="shortcuts" size="sm" icon={<CircleHelp size={16} />} onClick={openShortcuts} />
        </div>
        <div className="timeline-body sl-body">
          {doc && (
            <SpeakersLane
              words={words}
              turns={turns}
              labels={labels}
              nameOf={nameOf}
              suggestionOf={suggestionOf}
              selection={selection}
              onRetime={editing.onRetime}
              onMoveWords={editing.onMoveWords}
              onDraw={editing.onDraw}
              onEditWord={editing.editWordOnLane}
              onContextMenu={laneMenu.onLaneMenu}
              field={editable ? editing.field : null}
              onFieldDone={editing.onFieldDone}
              editable={editable}
              onSeek={seekClip}
              onBoundary={editing.onBoundary}
              duration={duration}
              laughter={laughter}
              waveform={waveform}
            />
          )}
        </div>
      </section>
      <LaneContextMenu menu={laneMenu.menu} onClose={laneMenu.close} onPick={laneMenu.onPick} />
      <Modal open={confirmRevert} onClose={() => setConfirmRevert(false)} title="Revert to Scribe?" className="confirm-modal">
        <p>This deletes the correction, every edit and Speaker name in it, and reopens the clip for review. Scribe's transcript is loaded again.</p>
        <div className="modal-actions">
          <Button onClick={() => setConfirmRevert(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmRevert(false);
              onRange(null);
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

/** Review state, save state and Mark reviewed; after it, Next clip and Unmark. */
export function ReviewBar({ ed, videoId, reviewed, unsure }: { ed: ClipReviewEditor; videoId: string; reviewed: boolean; unsure: number }) {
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
      <span className="review-bar-actions">
        {ed.doc &&
          (reviewed ? (
            <>
              <Button size="sm" variant="ghost" disabled={ed.reviewBusy} onClick={() => void ed.setReviewed(false)} title="Unmark reviewed: reopen this clip for review">
                Unmark
              </Button>
              <NextClip videoId={videoId} busy={ed.reviewBusy} />
            </>
          ) : (
            <Tip label="Mark reviewed" shortcut="markReviewed">
              <Button
                key="mark"
                size="sm"
                variant="primary"
                icon={ed.reviewBusy ? <Spinner size={14} /> : <Check size={14} />}
                disabled={ed.reviewBusy}
                onClick={() => void ed.setReviewed(true)}
              >
                Mark reviewed
              </Button>
            </Tip>
          ))}
      </span>
    </div>
  );
}

/** The main button of a reviewed clip: opens the next one of the To review list, if one is left. */
export function NextClip({ videoId, busy }: { videoId: string; busy: boolean }) {
  const server = useConnectedServer();
  const uploads = useReviewStates((s) => s.uploads);
  const states = useReviewStates((s) => s.states);
  const next = nextToReview(uploads, states, server, videoId);
  if (!next) {
    return (
      <Button key="done" size="sm" icon={<CheckCheck size={14} />} disabled>
        All reviewed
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

export function reviewDetail(review: ClipReview | null): string | undefined {
  if (!review) return undefined;
  const who = review.by ? `by ${review.by}` : review.automatic ? "automatically" : null;
  const when = review.at ? new Date(review.at).toLocaleString() : null;
  const saved = review.savedAt ? `last saved ${review.savedBy ? `by ${review.savedBy}, ` : ""}${new Date(review.savedAt).toLocaleString()}` : null;
  return [who, when, saved].filter(Boolean).join(" · ") || undefined;
}

export function Notices({ ed }: { ed: ClipReviewEditor }) {
  // After a reset there is nothing left to save; the notice says so.
  const unsaved = ed.save.error !== null && ed.save.status !== "reset";
  if (!ed.notice && !unsaved && !ed.reviewError) return null;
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
      {unsaved && (
        <Callout tone="danger">
          {/* Fireshare's message can hold a long address; the whole text is in the tooltip. */}
          <span className="clip-save-error" title={ed.save.error ?? undefined}>
            Not saved: {ed.save.error}
          </span>
          <button type="button" className="link-button" disabled={ed.save.status === "saving"} onClick={ed.retry}>
            Retry
          </button>
        </Callout>
      )}
      {ed.reviewError && <Callout tone="danger">{ed.reviewError}</Callout>}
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
