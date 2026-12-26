import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaptionsOff, CircleAlert, ExternalLink, RotateCcw, Sparkles, VideoOff, X } from "lucide-react";
import type { SessionSummary } from "../../bindings";
import { acceptAll, buildTurns, speakerLabels, suggestionFor } from "../../lib/correctionModel";
import { sentence } from "../../lib/failure";
import { formatPercent } from "../../lib/format";
import { tracksHeightFit } from "../../lib/laneGeometry";
import { recordingName } from "../../lib/library";
import type { QueueEntry } from "../../lib/reviewQueue";
import { LIMITS } from "../../lib/windowFit";
import { retryDownload, useClipVideo, useDownloadFraction } from "../../state/clipDownloads";
import { closeClipEditor, useClipEditor } from "../../state/clipEditor";
import { openInFireshare } from "../../state/reviewQueue";
import { useUi } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { CopyError } from "../CopyError";
import { Panel } from "../frame/Panel";
import { Button, IconButton } from "../ui/Button";
import { Callout, EmptyState, ProgressBar, Spinner } from "../ui/misc";
import { Modal } from "../ui/Modal";
import { Splitter } from "../ui/Splitter";
import { ClipBar } from "./ClipBar";
import { ClipStage } from "./ClipStage";
import { LaneContextMenu } from "./LaneContextMenu";
import { LaneViewButtons } from "./LaneViewButtons";
import { playSpan, seekClip, useClipPlayback } from "./playback";
import { personNames, speakerName, wordCount } from "./speakers";
import { SpeakerTracks } from "./SpeakerTracks";
import { TranscriptPanel } from "./TranscriptPanel";
import { useClipLoop } from "./useClipLoop";
import { useClipReview, type ClipReviewEditor } from "./useClipReview";
import { useClipSource } from "./useClipSource";
import { useClipWaveform } from "./useClipWaveform";
import { useClipSelection } from "./useClipSelection";
import { useClipShortcuts } from "./useClipShortcuts";
import { useLaneEditing } from "./useLaneEditing";
import { useLaneMenu } from "./useLaneMenu";
import type { EditedWord } from "./WordField";

/** How long a short message ("No more unsure words that way") shows. */
const FLASH_MS = 2200;

/** The narrowest the video and the transcript get beside each other, in px. */
const MIN_VIDEO = 360;
const MIN_TEXT = 300;

type Props = {
  entry: QueueEntry;
  /** The recordings of the Library, for the names of the two below. */
  sessions: readonly SessionSummary[];
  /** The recording that shows once the clip closes. */
  backTo: string | null;
};

/**
 * The clip editor, in the place of a recording's panels: the clip bar over the clip's video with
 * the transcript beside it, and the Speakers' tracks below. Every edit autosaves as the clip's
 * Correction on Fireshare. Keyed by the clip in `App`.
 */
export function ClipEditor({ entry, sessions, backTo }: Props) {
  const ed = useClipReview(entry.videoId, entry.url);
  const video = useClipVideo(entry);
  /** The file that plays, whose sound the Audio track shows; `null`: the video isn't on this PC (yet). */
  const file = video.kind === "here" ? video.file : null;
  const { source, onUnplayable } = useClipSource(file, file !== null && file !== entry.clipPath);
  const { waveform, audio: hasAudio } = useClipWaveform(file);
  // The Audio track is there from the start, so that the tracks don't move once the video is.
  const audio = hasAudio || video.kind === "downloading";
  const src = source.kind === "ready" ? source.src : null;
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const transcriptShare = useUi((s) => s.transcriptShare);
  const clipLaneHeight = useUi((s) => s.clipLaneHeight);
  const set = useUi((s) => s.set);
  const videoDuration = useClipPlayback((s) => s.duration);
  const { middle: editorWidth, body: editorHeight, clipTracksMax: laneMax, clipNarrow } = useFit();

  // What was clicked to open the clip would keep the focus, and with it Enter.
  const openings = useClipEditor((s) => s.openings);
  const main = useRef<HTMLElement>(null);
  useEffect(() => main.current?.focus({ preventScroll: true }), [openings]);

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
  /** The Speakers with a suggestion nobody has accepted yet. */
  const suggested = doc ? labels.filter((l) => suggestionFor(doc, ed.suggestions, l)).length : 0;
  const laughter = useMemo(() => ed.ctx?.laughter ?? [], [ed.ctx]);
  const editable = doc !== null && !ed.reviewBusy;
  /** 0 while nothing tells it: neither the video, nor its sound, nor Fireshare, nor a transcript. */
  const duration = Math.max(0, videoDuration, waveform?.meta.durationS ?? 0, ed.ctx?.duration ?? 0, ...words.map((w) => w.end), ...laughter.map((l) => l.end));
  const selection = useClipSelection(words);
  const { selected, onRange } = selection;
  const editing = useLaneEditing({ ed, words, labels, nameOf, duration, setFlash, selection });
  const { apply } = ed;
  const { onClash } = editing;
  /** The word whose field is open in the transcript. */
  const [transcriptField, setTranscriptField] = useState<EditedWord | null>(null);
  const laneMenu = useLaneMenu({ doc, words, labels, nameOf, editable, duration, setFlash, selection, editing });

  // The tracks' own height, apart from the recording timeline's: until the user drags it, every track
  // fits, as far as the video keeps its room.
  const laneHeight = Math.min(laneMax, Math.max(LIMITS.clipLaneHeight[0], clipLaneHeight ?? tracksHeightFit({ speakers: doc && labels.length, audio }, editorHeight)));

  const textMax = Math.max(MIN_TEXT, editorWidth - MIN_VIDEO);
  const textWidth = Math.min(textMax, Math.max(MIN_TEXT, Math.round(editorWidth * transcriptShare)));

  const noLoop = src === null ? "the clip's video can't play yet" : hasAudio ? undefined : "this clip has no sound that can be read";
  const toggleLoop = useClipLoop({ file, noLoop, selectedWords: selected.size, setFlash });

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
    editWord: selection.inTranscript ? (id, typed) => setTranscriptField({ id, typed }) : editing.editWordOnLane,
    deleteSelection: editing.deleteSelection,
  });

  return (
    <main ref={main} tabIndex={-1} className="column column-middle clip-editor">
      <ClipBar
        entry={entry}
        ed={ed}
        reviewed={reviewed}
        unsure={doc && words.filter((w) => w.unsure).length}
        cutFrom={entry.recording && recordingName(entry.recording, sessions)}
        back={backTo && (recordingName(backTo, sessions) ?? "the recording")}
        onClose={close}
        onRevert={() => setConfirmRevert(true)}
      />
      <div className="panel-gap" />
      <div className="clip-upper">
        <Panel label="Player" className="player-panel">
          {video.kind === "downloading" ? (
            <Downloading videoId={entry.videoId} />
          ) : video.kind === "failed" ? (
            <EmptyState icon={<VideoOff size={28} />} title="Could not download the video">
              <p className="muted load-error" title={video.message}>
                {video.message}
              </p>
              <div className="row">
                <Button icon={<RotateCcw size={14} />} onClick={() => retryDownload(entry.videoId)}>
                  Retry
                </Button>
                <OpenInFireshare entry={entry} />
              </div>
              <CopyError message={video.message} details={video.details} />
            </EmptyState>
          ) : video.kind === "missing" ? (
            <EmptyState icon={<VideoOff size={28} />} title="This clip's video isn't on this PC">
              {entry.recording && <p className="muted">Its file is gone, or its drive is not connected.</p>}
              <OpenInFireshare entry={entry} />
            </EmptyState>
          ) : source.kind === "ready" ? (
            <>
              {source.route.warn && (
                <div className="clip-player-warning">
                  <Callout tone="warn">
                    This player shows this video’s picture or sound wrongly. Set Video preview to “Original video when possible” to watch a copy it can show.
                  </Callout>
                </div>
              )}
              <ClipStage key={source.src} src={source.src} startAt={source.startAt} autoPlay={source.play} onUnplayable={onUnplayable} onLoop={toggleLoop} noLoop={noLoop} />
            </>
          ) : source.kind === "failed" ? (
            <EmptyState icon={<VideoOff size={28} />} title="Cannot play the clip here">
              <p className="muted load-error" title={source.message}>
                {source.message}
              </p>
              <CopyError message={source.message} details={source.details} />
              <OpenInFireshare entry={entry} />
            </EmptyState>
          ) : (
            <div className="center-fill clip-stage-opening">
              <Spinner size={22} />
              {source.proxy && (
                <span>
                  {source.need === "size" ? "This video is too large to play as it is. Making a smaller copy…" : "This player cannot show the clip as recorded. Making a copy it can show…"}
                </span>
              )}
            </div>
          )}
        </Panel>
        <Splitter
          axis="x"
          invert
          label="Resize the transcript"
          value={textWidth}
          min={MIN_TEXT}
          max={textMax}
          onChange={(v) => set({ transcriptShare: v / editorWidth })}
        />
        <div className="column" style={{ width: textWidth }}>
          <Panel label="Transcript" title="Transcript" actions={doc && <span className="tab-count num clip-words">{words.length} words</span>}>
            <Notices ed={ed} />
            <div className="clip-panel-body">
              {doc ? (
                <TranscriptPanel
                  words={words}
                  turns={turns}
                  nameOf={nameOf}
                  selected={selected}
                  labels={labels}
                  editable={editable}
                  onSelectTurn={selection.onSelectTurn}
                  onSelectWord={(w, byKey) => selection.onSelectWord(w, true, byKey)}
                  editing={transcriptField}
                  setEditing={setTranscriptField}
                  onMoveTurn={editing.onMoveTurn}
                  onEdit={editing.onEdit}
                  clipEnd={duration}
                  onInsertLine={editing.onInsertLine}
                  onDeleteLine={editing.onDeleteLine}
                  onPlay={playSpan}
                />
              ) : (
                <WithoutTranscript entry={entry} ed={ed} />
              )}
            </div>
          </Panel>
        </div>
      </div>
      <Splitter
        axis="y"
        invert
        label="Resize the Speaker tracks"
        value={laneHeight}
        min={LIMITS.clipLaneHeight[0]}
        max={laneMax}
        onChange={(v) => set({ clipLaneHeight: v })}
      />
      <Panel label="Speaker tracks" height={laneHeight}>
        <div className="timeline-toolbar">
          <LaneViewButtons />
          {selection.range ? (
            <span className="selection-readout">
              <span className="selection-length num">
                {wordCount(selected.size)}
              </span>
              <IconButton label="Clear the selection" shortcut="clipEscape" size="sm" icon={<X size={13} />} onClick={() => onRange(null)} />
            </span>
          ) : (
            doc && <span className="toolbar-text faint hide-narrow">Drag on the ruler to select words</span>
          )}
          {/* What a key did, or why it did nothing; here, so the clip bar never reflows. */}
          {flash && <span className="review-flash">{flash}</span>}
          <span className="spacer" />
          {suggested > 0 && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Sparkles size={13} />}
              disabled={!editable}
              title={`${suggested} ${suggested === 1 ? "suggestion" : "suggestions"} from Fireshare's voice model; nobody is named until you accept`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => apply((d) => acceptAll(d, ed.suggestions))}
            >
              Accept all
            </Button>
          )}
        </div>
        <SpeakerTracks
          words={words}
          turns={turns}
          labels={labels}
          nameOf={nameOf}
          speakers={
            doc && { doc, labels, persons: ed.persons, suggestions: ed.suggestions, isAddedInEditor: ed.isAddedInEditor, nameOf, personName, editable, apply, onClash }
          }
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
          narrow={clipNarrow}
          duration={duration}
          laughter={laughter}
          waveform={waveform}
          audio={audio}
        />
      </Panel>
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
    </main>
  );
}

const OpenInFireshare = ({ entry }: { entry: QueueEntry }) => (
  <Button icon={<ExternalLink size={14} />} onClick={() => openInFireshare(entry)}>
    Open in Fireshare
  </Button>
);

/** The player's place while the clip's video is on its way. */
function Downloading({ videoId }: { videoId: string }) {
  const fraction = useDownloadFraction(videoId);
  return (
    <div className="center-fill clip-stage-opening">
      <span className="num">Downloading the video…{fraction !== null && ` ${formatPercent(fraction)}`}</span>
      <ProgressBar value={fraction} label="Download of the video" />
    </div>
  );
}

/** The transcript's place while there is none: why, and what can be done. */
function WithoutTranscript({ entry, ed }: { entry: QueueEntry; ed: ClipReviewEditor }) {
  switch (ed.transcript) {
    case "transcribing":
      return (
        <EmptyState icon={<Spinner size={24} />} title="Transcribing…">
          <p className="muted">The transcript shows up here once Fireshare is done.</p>
        </EmptyState>
      );
    case "failed":
      return (
        <EmptyState icon={<CircleAlert size={26} className="danger" />} title="Transcription failed">
          <p className="muted">Fireshare could not transcribe this clip.</p>
          <OpenInFireshare entry={entry} />
        </EmptyState>
      );
    case "none":
      return (
        <EmptyState icon={<CaptionsOff size={26} />} title="No transcript">
          <p className="muted">Fireshare has none for this clip.</p>
        </EmptyState>
      );
    case "loadFailed":
      return (
        <EmptyState icon={<CircleAlert size={26} className="danger" />} title="Could not load the transcript">
          <p className="muted load-error" title={ed.loadError?.message}>
            {ed.loadError?.message}
          </p>
          <Button icon={<RotateCcw size={14} />} onClick={ed.retryLoad}>
            Retry
          </Button>
          {ed.loadError && <CopyError {...ed.loadError} />}
        </EmptyState>
      );
    default:
      return (
        <div className="center-fill">
          <Spinner size={20} />
        </div>
      );
  }
}

/** What went wrong with saving or the review, above the transcript. */
function Notices({ ed }: { ed: ClipReviewEditor }) {
  // After a refusal there is nothing left to save; the notice says so.
  const unsaved = ed.save.error !== null && ed.save.status !== "refused" ? sentence(`Not saved: ${ed.save.error}`) : null;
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
          {/* What Fireshare wrote in a refusal can be long; the whole text is in the tooltip. */}
          <span className="clip-save-error" title={unsaved}>
            {unsaved}
          </span>
          <button type="button" className="link-button" disabled={ed.save.status === "saving"} onClick={ed.retry}>
            Retry
          </button>{" "}
          <CopyError message={unsaved} details={ed.save.details} />
        </Callout>
      )}
      {ed.reviewError && (
        <Callout tone="danger">
          {ed.reviewError.message} <CopyError {...ed.reviewError} />
        </Callout>
      )}
    </div>
  );
}
