import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, Pause, Play, RotateCcw, Undo2, VideoOff, X } from "lucide-react";
import { commands, type ClipReview } from "../../bindings";
import { buildTurns, editWord, moveBoundary, moveWords, speakerLabels, splitWords, unsureWord, type Turn } from "../../lib/correctionModel";
import { formatTimecode } from "../../lib/format";
import { errorMessage, unwrap } from "../../lib/ipc";
import { reviewClipUrl } from "../../lib/replay";
import type { QueueEntry } from "../../lib/reviewState";
import { useShortcut } from "../../lib/shortcuts";
import { closeClipEditor } from "../../state/clipEditor";
import { openInFireshare } from "../../state/reviewQueue";
import { LIMITS, useUi } from "../../state/ui";
import { Button, IconButton } from "../ui/Button";
import { Badge, Callout, EmptyState, Kbd, Spinner } from "../ui/misc";
import { Modal } from "../ui/Modal";
import { Splitter } from "../ui/Splitter";
import { Tip } from "../ui/Tooltip";
import { bindClipVideo, seekClip, toggleClip, useClipPlayback } from "./playback";
import { SpeakerList } from "./SpeakerList";
import { personNames, speakerName, suggestionText } from "./speakers";
import { SpeakersLane, type Range } from "./SpeakersLane";
import { TranscriptPanel } from "./TranscriptPanel";
import { useClipReview, type ClipReviewEditor } from "./useClipReview";

/** J/K seek to a little before the unsure word, so Space plays it in context. */
const JUMP_LEAD_S = 0.4;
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
  const [src, setSrc] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const fileError = entry.clipPath ? openError : "The clip file is gone.";
  const [range, setRange] = useState<Range | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const inspectorWidth = useUi((s) => s.inspectorWidth);
  const timelineHeight = useUi((s) => s.timelineHeight);
  const set = useUi((s) => s.set);
  const videoDuration = useClipPlayback((s) => s.duration);

  // The local clip file, served by `replay://…/clip/<n>.mp4`.
  useEffect(() => {
    let live = true;
    if (!entry.clipPath) return;
    unwrap(commands.openReviewClip(entry.clipPath)).then(
      (n) => live && setSrc(reviewClipUrl(n)),
      (e: unknown) => live && setOpenError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [entry.clipPath]);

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
  const { apply } = ed;
  const onEdit = useCallback((id: string, text: string) => apply((d) => editWord(d, id, text)), [apply]);
  const onBoundary = useCallback((before: Turn, after: Turn, at: number) => apply((d) => moveBoundary(d, before, after, at)), [apply]);

  const reviewed = ed.review?.state === "reviewed";
  const editable = doc !== null && !ed.reviewBusy;

  /** Stores the last edit, then leaves. */
  const close = useCallback(() => {
    void ed.flushed().finally(() => closeClipEditor(entry.videoId));
  }, [ed, entry.videoId]);

  const jump = (dir: 1 | -1) => {
    // Step from the selected word, not only the playhead.
    const now = useClipPlayback.getState().t;
    const from = range ? (dir === 1 ? Math.max(now, range.a) : Math.min(now, range.a)) : now;
    const w = unsureWord(words, from, dir);
    if (!w) return setFlash("No more unsure words that way");
    seekClip(Math.max(0, w.start - JUMP_LEAD_S));
    setRange({ a: w.start, b: w.end });
  };

  useShortcut("clipPlayPause", toggleClip, src !== null);
  useShortcut("nextUnsure", () => jump(1), doc !== null);
  useShortcut("prevUnsure", () => jump(-1), doc !== null);
  useShortcut(
    "moveToSpeaker",
    (e) => {
      const label = labels[Number(e.key) - 1] as string | undefined;
      if (!label) return setFlash(`No Speaker ${e.key}`);
      if (!selected.size) return setFlash("Select words on the Speakers lane first");
      const moving = words.filter((w) => selected.has(w.id) && w.speaker !== label).length;
      if (!moving) return setFlash(`Already ${nameOf(label)}`);
      apply((d) => moveWords(d, [...selected], label));
      setFlash(`${moving} word(s) → ${nameOf(label)}`);
    },
    editable,
  );
  useShortcut(
    "splitSpeaker",
    () => {
      if (!selected.size) return setFlash("Select words on the Speakers lane first");
      apply((d) => splitWords(d, [...selected]));
      setFlash(`Split ${selected.size} word(s) into a new Speaker`);
    },
    editable,
  );
  useShortcut("undoEdit", () => {
    if (!ed.canUndo) return setFlash("Nothing to undo");
    ed.undo();
  });
  useShortcut("markReviewed", () => {
    if (reviewed) return setFlash("Already reviewed");
    if (editable) void ed.setReviewed(true);
  });
  useShortcut("clipEscape", () => {
    if (range) setRange(null);
    else close();
  });

  return (
    <div className="editor clip-editor">
      <div className="stage">
        {src ? (
          <ClipStage src={src} />
        ) : fileError ? (
          <EmptyState icon={<VideoOff size={28} />} title="Cannot play the clip here">
            <p className="muted">{fileError}</p>
            <Button icon={<ExternalLink size={14} />} onClick={() => openInFireshare(entry)}>
              Open in Fireshare
            </Button>
          </EmptyState>
        ) : (
          <div className="center-fill">
            <Spinner size={22} />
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
              />
              <p className="faint transcript-hint">Click a word to edit it. Enter saves, an empty word is deleted, extra words are inserted after it. Esc cancels.</p>
              <TranscriptPanel
                words={words}
                turns={turns}
                nameOf={nameOf}
                suggestionOf={suggestionOf}
                selected={selected}
                onSelectTurn={selectTurn}
                onSeek={seekClip}
                onEdit={onEdit}
              />
            </>
          )}
        </div>
      </aside>
      <Splitter
        axis="y"
        invert
        label="Resize the Speakers lane"
        value={timelineHeight}
        min={LIMITS.timelineHeight[0]}
        max={Math.min(LIMITS.timelineHeight[1], Math.round(window.innerHeight * 0.55))}
        onChange={(v) => set({ timelineHeight: v })}
      />
      <section className="timeline-panel" aria-label="Speakers lane">
        <div className="timeline-toolbar">
          <span className="toolbar-text muted">Speakers lane</span>
          <span className="toolbar-text faint">{selected.size ? `${selected.size} word(s) selected` : "Drag to select words"}</span>
          {/* What a key did, or why it did nothing; here, so the review bar never reflows. */}
          {flash && <span className="review-flash">{flash}</span>}
          <span className="spacer" />
          <span className="toolbar-text faint hide-narrow">
            <Kbd>1</Kbd>–<Kbd>9</Kbd> move to Speaker · <Kbd>N</Kbd> split · drag a boundary · click a turn to seek · <Kbd>J</Kbd>/<Kbd>K</Kbd> seek to unsure word ·{" "}
            <Kbd>Space</Kbd> play · <Kbd>Ctrl+Z</Kbd> undo · <Kbd>R</Kbd> reviewed · <Kbd>Esc</Kbd> clear / close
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
              onSeek={seekClip}
              onBoundary={onBoundary}
              duration={duration}
              laughter={laughter}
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

/** The clip's video with a small transport; feeds `useClipPlayback`. */
function ClipStage({ src }: { src: string }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const t = useClipPlayback((s) => s.t);
  const playing = useClipPlayback((s) => s.playing);
  const duration = useClipPlayback((s) => s.duration);

  useEffect(() => {
    if (!el) return;
    bindClipVideo(el);
    let frame = 0;
    const tick = () => {
      useClipPlayback.setState({ t: el.currentTime });
      if (!el.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      useClipPlayback.setState({ playing: true });
      tick();
    };
    const onPause = () => {
      cancelAnimationFrame(frame);
      useClipPlayback.setState({ playing: false, t: el.currentTime });
    };
    const onSeeked = () => useClipPlayback.setState({ t: el.currentTime });
    const onMeta = () => useClipPlayback.setState({ duration: Number.isFinite(el.duration) ? el.duration : 0 });
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("loadedmetadata", onMeta);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("loadedmetadata", onMeta);
      bindClipVideo(null);
    };
  }, [el]);

  return (
    <div className="player">
      <div className="video-frame">
        <video ref={setEl} src={src} preload="auto" playsInline onClick={toggleClip} />
      </div>
      <div className="transport">
        <div className="transport-group">
          <IconButton
            label={playing ? "Pause" : "Play"}
            shortcut="clipPlayPause"
            variant="primary"
            className="play-button"
            icon={playing ? <Pause size={16} /> : <Play size={16} />}
            onClick={toggleClip}
          />
          <span className="timecode mono">
            {formatTimecode(t, 2)} <span className="faint">/ {formatTimecode(duration)}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
