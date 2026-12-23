// PROTOTYPE (#143), throwaway. Three ways the clip editor can sit in the chosen layout, switchable via `?clip=` and the yellow bar.
//   A  Every panel keeps its place: Library and Jobs left, Transcript where Highlights are, Speakers where Export is, review button at the bottom right.
//   B  A review desk: a clip bar on top holds everything about the clip, the To review list replaces the library, tracks run under the transcript.
//   C  Text first: a small video beside a wide transcript, tracks over the full width, recording and clip as two tabs in the top bar.
// All edits, keys and gestures are the real ones; the hooks are those of `ClipEditor`.
//   D  The chosen mix: C, but Library and Jobs stay as they were, with B's clip bar; Add Speaker is a row under the last Speaker.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowLeft, AudioLines, Check, ChevronRight, ExternalLink, Library as LibraryIcon, ListTodo, MoreHorizontal, Redo2, RotateCcw, ScrollText, Sparkles, SquarePlay, Undo2, UserRoundPlus, UsersRound, VideoOff, X } from "lucide-react";
import { ClipStage } from "../../components/clipEditor/ClipStage";
import { NextClip, Notices, REVIEW_LABEL, reviewDetail, SAVE_LABEL } from "../../components/clipEditor/ClipEditor";
import { LaneContextMenu } from "../../components/clipEditor/LaneContextMenu";
import { LaneViewButtons } from "../../components/clipEditor/LaneViewButtons";
import { scrollLaneTo, useClipLaneView } from "../../components/clipEditor/laneView";
import { playSpan, seekClip, useClipPlayback } from "../../components/clipEditor/playback";
import { SpeakerList } from "../../components/clipEditor/SpeakerList";
import { percent, personNames, speakerColor, speakerName, speakerNumberName, suggestionText } from "../../components/clipEditor/speakers";
import { SpeakersLane } from "../../components/clipEditor/SpeakersLane";
import { TranscriptPanel } from "../../components/clipEditor/TranscriptPanel";
import { useClipReview } from "../../components/clipEditor/useClipReview";
import { useClipSelection } from "../../components/clipEditor/useClipSelection";
import { useClipShortcuts } from "../../components/clipEditor/useClipShortcuts";
import { useClipSource } from "../../components/clipEditor/useClipSource";
import { useClipWaveform } from "../../components/clipEditor/useClipWaveform";
import { useLaneEditing } from "../../components/clipEditor/useLaneEditing";
import { useLaneMenu } from "../../components/clipEditor/useLaneMenu";
import { Library } from "../../components/library/Library";
import { Button, IconButton } from "../../components/ui/Button";
import { EmptyState, Kbd, Spinner } from "../../components/ui/misc";
import { Modal } from "../../components/ui/Modal";
import { Splitter } from "../../components/ui/Splitter";
import { acceptAll, addSpeaker, buildTurns, mergeSpeakers, setPerson, speakerLabels, suggestionFor } from "../../lib/correctionModel";
import { formatRelativeDate, formatTimecode } from "../../lib/format";
import { laneLayout } from "../../lib/laneGeometry";
import type { QueueEntry } from "../../lib/reviewState";
import { useShortcut } from "../../lib/shortcuts";
import { closeClipEditor } from "../../state/clipEditor";
import { openInFireshare } from "../../state/reviewQueue";
import { JobsList, JobsTabs, PanelTab, ReviewList, useJobCounts, useReviewQueue } from "../Jobs";
import { AppButtons, Panel, RailButton, Refresh, type ShellProps } from "../Shell";
import { setLayoutState, useLayout } from "../state";
import { setDesk, useDesk } from "./state";

const FLASH_MS = 2200;

/** Everything `ClipEditor` wires together, without its layout. */
function useClip(entry: QueueEntry) {
  const ed = useClipReview(entry.videoId);
  const { source, onUnplayable } = useClipSource(entry.clipPath);
  const waveform = useClipWaveform(entry.clipPath);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const videoDuration = useClipPlayback((s) => s.duration);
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
  const editing = useLaneEditing({ ed, words, labels, nameOf, duration, setFlash, selection });
  const [transcriptField, setTranscriptField] = useState<string | null>(null);
  const laneMenu = useLaneMenu({ doc, words, labels, nameOf, editable, duration, setFlash, selection, editing });
  const reviewed = ed.review?.state === "reviewed";
  const close = () => void closeClipEditor();
  useClipShortcuts({
    ed, src: source.kind === "ready" ? source.src : null, words, labels, nameOf, selection, setFlash, onClash: editing.onClash, reviewed, editable, close, duration,
    editWord: selection.inTranscript ? setTranscriptField : editing.editWordOnLane,
    deleteSelection: editing.deleteSelection,
  });
  return { entry, ed, source, onUnplayable, waveform, flash, confirmRevert, setConfirmRevert, doc, words, turns, labels, personName, nameOf, suggestionOf, laughter, editable, duration, selection, editing, transcriptField, setTranscriptField, laneMenu, reviewed, close, unsure: words.filter((w) => w.unsure).length };
}
type C = ReturnType<typeof useClip>;

export function ClipWorkspace({ p, entry }: { p: ShellProps; entry: QueueEntry }) {
  const c = useClip(entry);
  const { variant, words } = useDesk();
  const toggleLeft = () => {
    const s = useDesk.getState();
    if (s.variant === "A" || s.variant === "D") setLayoutState((l) => ({ aLibrary: !l.aLibrary }));
    if (s.variant === "B") setDesk({ bLeft: s.bLeft === "library" ? "review" : "library" });
    if (s.variant === "C") setDesk({ cLeft: s.cLeft === "library" ? null : "library" });
  };
  useShortcut("library", toggleLeft);
  // Opening a clip shows its list; a collapsed Jobs panel stays collapsed.
  useEffect(() => setLayoutState({ jobsTab: "review" }), []);
  const Variant = { D: VariantD, A: VariantA, B: VariantB, C: VariantC }[variant];
  return (
    <div className={`cd cd-${variant} cd-words-${words}`}>
      <Variant p={p} c={c} />
      <LaneContextMenu menu={c.laneMenu.menu} onClose={c.laneMenu.close} onPick={c.laneMenu.onPick} />
      <Modal open={c.confirmRevert} onClose={() => c.setConfirmRevert(false)} title="Revert to Scribe?" className="confirm-modal">
        <p>This deletes the correction, every edit and Speaker name in it, and reopens the clip for review. Scribe's transcript is loaded again.</p>
        <div className="modal-actions">
          <Button onClick={() => c.setConfirmRevert(false)}>Cancel</Button>
          <Button variant="danger" onClick={() => { c.setConfirmRevert(false); c.selection.onRange(null); void c.ed.revert(); }}>Revert</Button>
        </div>
      </Modal>
    </div>
  );
}

// --- pieces every layout uses -------------------------------------------------------------------

function Stage({ c }: { c: C }) {
  const { source } = c;
  if (source.kind === "ready") return <ClipStage key={source.src} src={source.src} startAt={source.startAt} autoPlay={source.play} onUnplayable={c.onUnplayable} />;
  if (source.kind === "failed") return <EmptyState icon={<VideoOff size={28} />} title="Cannot play the clip here"><p className="muted">{source.message}</p><Button icon={<ExternalLink size={14} />} onClick={() => openInFireshare(c.entry)}>Open in Fireshare</Button></EmptyState>;
  return <div className="center-fill"><Spinner size={22} /></div>;
}

function Text({ c }: { c: C }) {
  const { ed, doc, editing } = c;
  return (
    <div className="cd-text">
      <Notices ed={ed} />
      {ed.loadError ? (
        <EmptyState title="Could not load the transcript"><p className="muted load-error">{ed.loadError}</p><Button icon={<RotateCcw size={14} />} onClick={ed.retryLoad}>Retry</Button></EmptyState>
      ) : !doc || !ed.ctx ? (
        <div className="center-fill"><Spinner size={20} /></div>
      ) : (
        <TranscriptPanel
          words={c.words} turns={c.turns} nameOf={c.nameOf} suggestionOf={c.suggestionOf} selected={c.selection.selected} labels={c.labels} editable={c.editable}
          onSelectTurn={c.selection.onSelectTurn} onSelectWord={(w) => c.selection.onSelectWord(w, true)} editing={c.transcriptField} setEditing={c.setTranscriptField}
          onMoveTurn={editing.onMoveTurn} onSeek={seekClip} onEdit={editing.onEdit} clipEnd={c.duration} onInsertLine={editing.onInsertLine} onDeleteLine={editing.onDeleteLine} onPlay={playSpan}
        />
      )}
    </div>
  );
}

function Speakers({ c }: { c: C }) {
  if (!c.doc) return null;
  return <div className="cd-speakers"><SpeakerList doc={c.doc} labels={c.labels} persons={c.ed.persons} suggestions={c.ed.suggestions} isAddedInEditor={c.ed.isAddedInEditor} nameOf={c.nameOf} personName={c.personName} apply={c.ed.apply} onClash={c.editing.onClash} folded={false} onFold={() => {}} /></div>;
}

const UndoRedo = ({ c }: { c: C }) => (
  <>
    <IconButton label="Undo" shortcut="undoEdit" size="sm" icon={<Undo2 size={15} />} disabled={!c.ed.canUndo} onClick={c.ed.undo} />
    <IconButton label="Redo" shortcut="redoEdit" size="sm" icon={<Redo2 size={15} />} disabled={!c.ed.canRedo} onClick={c.ed.redo} />
  </>
);

/** What is needed once in a while. */
function More({ c }: { c: C }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button type="button" className="btn btn-icon btn-ghost btn-sm" aria-label="More"><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="popover menu" align="end" sideOffset={4} collisionPadding={8}>
          <DropdownMenu.Item className="menu-item" onSelect={() => openInFireshare(c.entry)}><ExternalLink size={14} /> Open in Fireshare</DropdownMenu.Item>
          {c.reviewed && <DropdownMenu.Item className="menu-item" onSelect={() => void c.ed.setReviewed(false)}><RotateCcw size={14} /> Unmark reviewed</DropdownMenu.Item>}
          <DropdownMenu.Item className="menu-item danger" disabled={!c.editable || !c.ed.save.correctionId} onSelect={() => c.setConfirmRevert(true)}><RotateCcw size={14} /> Revert to Scribe…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Review state, unsure words and whether everything is stored, as one quiet line. */
function State({ c }: { c: C }) {
  const { ed } = c;
  const label = ed.review?.state ? REVIEW_LABEL[ed.review.state] : null;
  const save = ed.save.error ? "Not saved" : (SAVE_LABEL[ed.save.status] ?? (ed.save.correctionId ? "Saved" : null));
  return (
    <span className="cd-state" title={reviewDetail(ed.review)}>
      {label && <b className={c.reviewed ? "is-done" : ""}>{c.reviewed && <Check size={13} />}{label}</b>}
      {c.doc && <span className={c.unsure ? "cd-unsure" : ""}>{c.unsure ? `${c.unsure} unsure` : "No unsure words"}</span>}
      {save && <span className={ed.save.error ? "danger" : "faint"}>{save}</span>}
    </span>
  );
}

function MainButton({ c, size = "sm" }: { c: C; size?: "sm" | "lg" }) {
  if (!c.doc) return null;
  if (c.reviewed) return <NextClip videoId={c.entry.videoId} busy={c.ed.reviewBusy} />;
  return (
    <Button size={size} variant="primary" icon={c.ed.reviewBusy ? <Spinner size={14} /> : <Check size={14} />} disabled={c.ed.reviewBusy} onMouseDown={(e) => e.preventDefault()} onClick={() => void c.ed.setReviewed(true)}>
      Mark reviewed <Kbd>R</Kbd>
    </Button>
  );
}

const Clock = () => <span className="pt-clock">{formatTimecode(useClipPlayback((s) => s.t), 1)}</span>;

/** A Speaker track's header. Plain: number, name, suggestion. With `controls` it replaces the Speaker list. */
function Header({ c, l, i, controls }: { c: C; l: string; i: number; controls: boolean }) {
  const { ed, doc, labels, personName } = c;
  if (!doc) return null;
  const key = <span className="cd-key" title={`Press ${i + 1} to move the selected words to this Speaker`} style={{ visibility: i < 9 ? "visible" : "hidden" }}>{i + 1}</span>;
  const mine = doc.persons[l] ?? null;
  const suggestion = suggestionFor(doc, ed.suggestions, l);
  if (!controls) return <>{key}<span className={`pt-name truncate ${mine === null ? "is-anon" : ""}`}>{c.nameOf(l)}</span>{mine === null && suggestion && <span className="suggestion-chip truncate">{suggestion.name}?</span>}</>;
  const merge = (into: string) => ed.apply((d) => mergeSpeakers(d, l, into, d.persons[into] ?? mine, c.editing.onClash));
  return (
    <>
      {key}
      <select className={`select cd-person ${mine === null ? "is-anon" : ""}`} aria-label={`Person of ${c.nameOf(l)}`} value={mine ?? ""} onChange={(e) => { const v = e.target.value; e.currentTarget.blur(); ed.apply((d) => setPerson(d, l, v === "" ? null : Number(v))); }}>
        <option value="">{mine === null ? speakerNumberName(l) : `${speakerNumberName(l)} (anonymous)`}</option>
        {ed.persons.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        {mine !== null && !ed.persons.some((x) => x.id === mine) && <option value={mine}>{personName(mine)}</option>}
      </select>
      {mine === null && suggestion && (
        <button type="button" className="cd-accept" title={`Fireshare's voice model suggests ${suggestion.name} (${percent(suggestion.score)}). Click to accept.`} onMouseDown={(e) => e.preventDefault()} onClick={() => ed.apply((d) => setPerson(d, l, suggestion.personId))}>
          <Check size={12} />{suggestion.name}? {percent(suggestion.score)}
        </button>
      )}
      <span className="spacer" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="line-menu cd-head-menu" aria-label={`Menu of ${c.nameOf(l)}`}><MoreHorizontal size={15} /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="popover menu" align="start" sideOffset={4} collisionPadding={8}>
            <DropdownMenu.Label className="cd-menu-label">Merge {c.nameOf(l)} into</DropdownMenu.Label>
            {labels.filter((x) => x !== l).map((x) => <DropdownMenu.Item key={x} className="menu-item" onSelect={() => merge(x)}><i className="cd-dot" style={{ background: speakerColor(x) }} />{c.nameOf(x)}</DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}

/** The whole clip with every turn, and the visible part as a window to drag; it replaces the scrollbar. */
function WholeClip({ c }: { c: C }) {
  const { start, end } = useClipLaneView();
  const t = useClipPlayback((s) => s.t);
  const ref = useRef<HTMLDivElement>(null);
  const pct = (s: number) => `${(s / c.duration) * 100}%`;
  const onPointerDown = (e: ReactPointerEvent) => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    const at = (x: number) => ((x - r.left) / r.width) * c.duration;
    const inside = at(e.clientX) >= start && at(e.clientX) <= end;
    const grab = inside ? at(e.clientX) - start : (end - start) / 2;
    const move = (ev: PointerEvent) => scrollLaneTo(at(ev.clientX) - grab);
    if (!inside) scrollLaneTo(at(e.clientX) - grab);
    el.setPointerCapture(e.pointerId);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", () => el.removeEventListener("pointermove", move), { once: true });
  };
  return (
    <div className="cd-whole">
      <div className="cd-whole-head">Whole clip</div>
      <div className="cd-whole-lane" ref={ref} onPointerDown={onPointerDown}>
        {c.turns.map((tu, k) => <i key={k} style={{ left: pct(tu.start), width: pct(tu.end - tu.start), top: `${12 + (76 / Math.max(1, c.labels.length)) * c.labels.indexOf(tu.speaker)}%`, height: `${Math.max(12, 76 / Math.max(1, c.labels.length) - 4)}%`, background: speakerColor(tu.speaker) }} />)}
        <b className="cd-whole-head-line" style={{ left: pct(Math.min(t, c.duration)) }} />
        {end > start && <div className="pt-window" style={{ left: pct(start), width: pct(end - start) }} />}
      </div>
    </div>
  );
}

function laneFit(c: C) {
  return laneLayout(Math.max(1, c.labels.length), { wave: c.waveform !== null }).trackHeight + 32 + 24 + (useDesk.getState().speakers === "headers" ? 4 : 0);
}

function Lane({ c, toolbar }: { c: C; toolbar?: ReactNode }) {
  const controls = useDesk((s) => s.speakers) === "headers";
  const stored = useDesk((s) => s.laneH);
  const height = Math.min(stored ?? laneFit(c), Math.round(window.innerHeight * 0.6));
  const n = c.selection.selected.size;
  const pending = c.doc ? c.labels.filter((l) => suggestionFor(c.doc!, c.ed.suggestions, l)).length : 0;
  return (
    <>
      <Splitter axis="y" invert label="Resize the Speaker tracks" value={height} min={150} max={Math.round(window.innerHeight * 0.6)} onChange={(laneH) => setDesk({ laneH })} />
      <section className={`pl-panel cd-lane ${controls ? "has-controls" : ""}`} style={{ height }} aria-label="Speakers lane">
        <div className="timeline-toolbar">
          <LaneViewButtons />
          {toolbar}
          {n > 0 && <span className="selection-readout">{n} {n === 1 ? "word" : "words"}<IconButton label="Clear the selection" size="sm" icon={<X size={13} />} onClick={() => c.selection.onRange(null)} /></span>}
          {c.flash && <span className="review-flash">{c.flash}</span>}
          <span className="spacer" />
          {controls && c.doc && (
            <>
              {pending > 0 && <Button size="sm" variant="ghost" className="cd-wide" icon={<Sparkles size={13} />} onClick={() => c.ed.apply((d) => acceptAll(d, c.ed.suggestions))}>Accept {pending === 1 ? "the name" : `${pending} names`}</Button>}
            </>
          )}
        </div>
        <div className="cd-tracks">
          {c.doc && (
            <SpeakersLane
              words={c.words} turns={c.turns} labels={c.labels} nameOf={c.nameOf} suggestionOf={c.suggestionOf} selection={c.selection}
              onRetime={c.editing.onRetime} onMoveWords={c.editing.onMoveWords} onDraw={c.editing.onDraw} onEditWord={c.editing.editWordOnLane} onContextMenu={c.laneMenu.onLaneMenu}
              field={c.editable ? c.editing.field : null} onFieldDone={c.editing.onFieldDone} editable={c.editable} onSeek={seekClip} onBoundary={c.editing.onBoundary}
              duration={c.duration} laughter={c.laughter} waveform={c.waveform} clock={<Clock />} below={<button type="button" className="cd-add" disabled={!c.editable} title="A Speaker for a voice Scribe missed. Words dropped on this row get a new Speaker too." onMouseDown={(e) => e.preventDefault()} onClick={() => c.ed.apply(addSpeaker)}><UserRoundPlus size={14} /> Add Speaker</button>} header={(l, i) => <Header c={c} l={l} i={i} controls={controls} />}
            />
          )}
        </div>
        <WholeClip c={c} />
      </section>
    </>
  );
}

const Logo = () => <><img src="/icon.svg" alt="" width={20} height={20} /><strong>SteamReplay</strong></>;
const recordingName = (p: ShellProps) => (p.detail ? `${p.detail.summary.gameName}, ${formatRelativeDate(p.detail.summary.startedAt)}` : null);

const LibraryPanel = ({ p }: { p: ShellProps }) => <Panel title="Library" actions={<Refresh p={p} />} className="is-grow"><Library sessions={p.sessions} selectedId={null} onSelect={p.onSelect} /></Panel>;

/** Back, title, state, undo, and the main button: everything about the clip as a whole. */
function ClipBar({ p, c }: { p: ShellProps; c: C }) {
  const { awaiting } = useReviewQueue();
  return (
    <div className="pl-panel cd-bar">
      <Button size="sm" icon={<ArrowLeft size={14} />} title="Esc" onClick={c.close}>{p.detail ? "Recording" : "Close"}</Button>
      <span className="cd-bar-title"><strong className="truncate">{c.entry.title}</strong><span className="muted truncate">Clip{p.detail ? ` · ${recordingName(p)}` : ""} · {awaiting.length} left to review</span></span>
      <State c={c} />
      <span className="toolbar-sep" />
      <UndoRedo c={c} /><More c={c} />
      <MainButton c={c} />
    </div>
  );
}

// --- D ------------------------------------------------------------------------------------------

function VariantD({ p, c }: { p: ShellProps; c: C }) {
  const s = useLayout();
  const d = useDesk();
  const { active, failed } = useJobCounts();
  const own = d.speakers === "panel";
  const upper = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.observe(upper.current!);
    return () => observer.disconnect();
  }, []);
  const textW = Math.round(width * d.textShare);
  return (
    <>
      <header className="pl-top"><Logo /><span className="spacer" /><AppButtons p={p} side="bottom" /></header>
      <div className="pl-row">
        <nav className="pl-rail">
          <RailButton label="Library" icon={<LibraryIcon size={18} />} on={s.aLibrary} onClick={() => setLayoutState({ aLibrary: !s.aLibrary })} />
          <RailButton label="Jobs" icon={<ListTodo size={18} />} on={s.aJobs} badge={failed || active} warn={failed > 0} onClick={() => setLayoutState({ aJobs: !s.aJobs })} />
        </nav>
        {(s.aLibrary || s.aJobs) && (
          <>
            <div className="pl-col" style={{ width: s.left }}>
              {s.aLibrary && <LibraryPanel p={p} />}
              {s.aLibrary && s.aJobs && <Splitter axis="y" invert label="Resize Jobs" value={s.jobsH} min={90} max={560} onChange={(jobsH) => setLayoutState({ jobsH })} />}
              {s.aJobs && <Panel tabs={<JobsTabs value={s.jobsTab} />} className={s.aLibrary ? "" : "is-grow"} style={s.aLibrary ? { height: s.jobsH } : undefined}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
            </div>
            <Splitter axis="x" label="Resize the library" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} />
          </>
        )}
        <div className="pl-col is-center">
          <ClipBar p={p} c={c} />
          <div className="pl-gap" />
          <div className="cd-upper" ref={upper}>
            <section className="pl-panel is-grow pl-player"><Stage c={c} /></section>
            <Splitter axis="x" invert label="Resize the transcript" value={textW} min={320} max={Math.round(width * 0.7)} onChange={(w) => setDesk({ textShare: w / width })} />
            <div className="pl-col" style={{ width: textW }}>
              <Panel className="is-grow cd-script" tabs={<PanelTab on onClick={() => {}} count={c.words.length}>Transcript</PanelTab>}>{own && <Speakers c={c} />}<Text c={c} /></Panel>
            </div>
          </div>
          <Lane c={c} />
        </div>
        <span className="cd-edge" />
      </div>
    </>
  );
}

// --- A ------------------------------------------------------------------------------------------

function VariantA({ p, c }: { p: ShellProps; c: C }) {
  const s = useLayout();
  const d = useDesk();
  const { active, failed } = useJobCounts();
  const back = recordingName(p);
  const own = d.speakers === "panel";
  const right = d.transcript || (own && d.speakersPanel);
  return (
    <>
      <header className="pl-top">
        <Logo />
        <span className="pl-top-mid cd-crumbs">
          {back && <><button type="button" className="cd-crumb" title="Back to the recording (Esc)" onClick={c.close}>{back}</button><ChevronRight size={14} className="faint" /></>}
          <span className="cd-chip"><SquarePlay size={13} /> Clip</span>
          <strong className="truncate">{c.entry.title}</strong>
          <IconButton label="Close the clip" shortcut="clipEscape" size="sm" tooltipSide="bottom" icon={<X size={15} />} onClick={c.close} />
        </span>
        <AppButtons p={p} side="bottom" />
      </header>
      <div className="pl-row">
        <nav className="pl-rail">
          <RailButton label="Library" icon={<LibraryIcon size={18} />} on={s.aLibrary} onClick={() => setLayoutState({ aLibrary: !s.aLibrary })} />
          <RailButton label="Jobs" icon={<ListTodo size={18} />} on={s.aJobs} badge={failed || active} warn={failed > 0} onClick={() => setLayoutState({ aJobs: !s.aJobs })} />
        </nav>
        {(s.aLibrary || s.aJobs) && (
          <>
            <div className="pl-col" style={{ width: s.left }}>
              {s.aLibrary && <LibraryPanel p={p} />}
              {s.aLibrary && s.aJobs && <Splitter axis="y" invert label="Resize Jobs" value={s.jobsH} min={90} max={560} onChange={(jobsH) => setLayoutState({ jobsH })} />}
              {s.aJobs && <Panel tabs={<JobsTabs value={s.jobsTab} />} className={s.aLibrary ? "" : "is-grow"} style={s.aLibrary ? { height: s.jobsH } : undefined}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
            </div>
            <Splitter axis="x" label="Resize the library" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} />
          </>
        )}
        <div className="pl-col is-center">
          <section className="pl-panel is-grow pl-player"><Stage c={c} /></section>
          <Lane c={c} />
        </div>
        {right && (
          <>
            <Splitter axis="x" invert label="Resize the right side" value={s.right} min={300} max={620} onChange={(r) => setLayoutState({ right: r })} />
            <div className="pl-col" style={{ width: s.right + 16 }}>
              {d.transcript && (
                <Panel className="is-grow" tabs={<PanelTab on onClick={() => {}} count={c.words.length}>Transcript</PanelTab>} actions={<><UndoRedo c={c} /><More c={c} /></>}>
                  <Text c={c} />
                  {!(own && d.speakersPanel) && <footer className="cd-foot"><State c={c} /><MainButton c={c} size="lg" /></footer>}
                </Panel>
              )}
              {d.transcript && own && d.speakersPanel && <Splitter axis="y" invert label="Resize Speakers" value={d.speakersH} min={150} max={480} onChange={(speakersH) => setDesk({ speakersH })} />}
              {own && d.speakersPanel && (
                <Panel className={d.transcript ? "" : "is-grow"} style={d.transcript ? { height: d.speakersH } : undefined} tabs={<PanelTab on onClick={() => {}} count={c.labels.length}>Speakers</PanelTab>}>
                  <Speakers c={c} />
                  <footer className="cd-foot"><State c={c} /><MainButton c={c} size="lg" /></footer>
                </Panel>
              )}
            </div>
          </>
        )}
        <nav className="pl-rail">
          <RailButton side="left" label="Transcript" icon={<ScrollText size={18} />} on={d.transcript} onClick={() => setDesk({ transcript: !d.transcript })} />
          {own && <RailButton side="left" label="Speakers" icon={<UsersRound size={18} />} on={d.speakersPanel} onClick={() => setDesk({ speakersPanel: !d.speakersPanel })} />}
        </nav>
      </div>
    </>
  );
}

// --- B ------------------------------------------------------------------------------------------

function VariantB({ p, c }: { p: ShellProps; c: C }) {
  const s = useLayout();
  const d = useDesk();
  const { active, failed } = useJobCounts();
  const own = d.speakers === "panel";
  return (
    <>
      <header className="pl-top"><Logo /><span className="spacer" /><AppButtons p={p} side="bottom" /></header>
      <div className="pl-row">
        <nav className="pl-rail">
          <RailButton label="Library" icon={<LibraryIcon size={18} />} on={d.bLeft === "library"} onClick={() => setDesk({ bLeft: d.bLeft === "library" ? "review" : "library" })} />
          <RailButton label="Jobs and To review" icon={<ListTodo size={18} />} on={d.bLeft === "review"} badge={failed || active} warn={failed > 0} onClick={() => setDesk({ bLeft: "review" })} />
        </nav>
        <div className="pl-col" style={{ width: s.left }}>
          {d.bLeft === "library" ? <LibraryPanel p={p} /> : <Panel className="is-grow" tabs={<JobsTabs value={s.jobsTab} />}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
        </div>
        <Splitter axis="x" label="Resize the left side" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} />
        <div className="pl-col is-center">
          <ClipBar p={p} c={c} />
          <div className="pl-gap" />
          <div className="cd-upper">
            <section className="pl-panel is-grow pl-player"><Stage c={c} /></section>
            <Splitter axis="x" invert label="Resize the transcript" value={s.right} min={300} max={620} onChange={(r) => setLayoutState({ right: r })} />
            <div className="pl-col" style={{ width: s.right + 36 }}>
              <Panel className="is-grow" tabs={<PanelTab on onClick={() => {}} count={c.words.length}>Transcript</PanelTab>}>{own && <Speakers c={c} />}<Text c={c} /></Panel>
            </div>
          </div>
          <Lane c={c} />
        </div>
        <span className="cd-edge" />
      </div>
    </>
  );
}

// --- C ------------------------------------------------------------------------------------------

function VariantC({ p, c }: { p: ShellProps; c: C }) {
  const s = useLayout();
  const d = useDesk();
  const { active, failed } = useJobCounts();
  const back = recordingName(p);
  const own = d.speakers === "panel";
  return (
    <>
      <header className="pl-top">
        <Logo />
        <span className="pl-top-mid cd-docs">
          {back && <button type="button" className="cd-doc" title="Back to the recording (Esc)" onClick={c.close}><AudioLines size={14} /><span className="truncate">{back}</span></button>}
          <span className="cd-doc is-on"><SquarePlay size={14} /><strong className="truncate">{c.entry.title}</strong><button type="button" aria-label="Close the clip" title="Close the clip (Esc)" onClick={c.close}><X size={13} /></button></span>
        </span>
        <AppButtons p={p} side="bottom" />
      </header>
      <div className="pl-row">
        <nav className="pl-rail">
          <RailButton label="Library" icon={<LibraryIcon size={18} />} on={d.cLeft === "library"} onClick={() => setDesk({ cLeft: d.cLeft === "library" ? null : "library" })} />
          <RailButton label="Jobs" icon={<ListTodo size={18} />} on={d.cLeft === "jobs"} badge={failed || active} warn={failed > 0} onClick={() => setDesk({ cLeft: d.cLeft === "jobs" ? null : "jobs" })} />
        </nav>
        {d.cLeft && (
          <>
            <div className="pl-col" style={{ width: s.left }}>{d.cLeft === "library" ? <LibraryPanel p={p} /> : <Panel className="is-grow" tabs={<JobsTabs value={s.jobsTab} />}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}</div>
            <Splitter axis="x" label="Resize the left side" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} />
          </>
        )}
        <div className="pl-col is-center">
          <div className="cd-upper">
            <section className="pl-panel is-grow pl-player"><Stage c={c} /></section>
            <Splitter axis="x" invert label="Resize the transcript" value={d.textW} min={380} max={900} onChange={(textW) => setDesk({ textW })} />
            <div className="pl-col" style={{ width: d.textW } as CSSProperties}>
              <Panel className="is-grow cd-script" title="Transcript" actions={<><State c={c} /><span className="toolbar-sep" /><More c={c} /><MainButton c={c} /></>}>{own && <Speakers c={c} />}<Text c={c} /></Panel>
            </div>
          </div>
          <Lane c={c} toolbar={<><UndoRedo c={c} /><span className="toolbar-sep" /></>} />
        </div>
        <span className="cd-edge" />
      </div>
    </>
  );
}
