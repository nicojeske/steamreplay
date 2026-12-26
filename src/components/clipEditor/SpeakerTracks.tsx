import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Laugh, UserRoundPlus } from "lucide-react";
import type { Laughter } from "../../bindings";
import { addSpeaker, planGroupMove, planStretch, spanOf as spanOfWords, turnBoundaries, type Turn, type Word } from "../../lib/correctionModel";
import { formatTimecode } from "../../lib/format";
import {
  addRowHeights,
  wordLabelTop,
  LAUGH_H,
  placeWordLabels,
  pxToTime,
  ROW_H,
  spanOf,
  speakerRows,
  timeToPx,
  turnsShowText,
  WORD_H,
  WORD_TOP,
  wordBlockText,
  type LaneView,
  type WheelIntent,
} from "../../lib/laneGeometry";
import type { WaveformTiles } from "../../lib/waveform";
import { PlayheadLine, Ticks } from "../tracks/marks";
import { useTextMeasure } from "../tracks/textWidth";
import { Track } from "../tracks/Track";
import { TrackFrame } from "../tracks/TrackFrame";
import { TrackStrip } from "../tracks/TrackStrip";
import { Wave } from "../tracks/Wave";
import { laneFollowTick, lanePlaying, panLane, resetLane, revealHiddenWord, scrollLaneTo, setLaneSize, useClipLaneView, zoomLaneAround } from "./laneView";
import { isLooping, setLoopSpan, useClipPlayback, useCurrentWordIds } from "./playback";
import { SpeakerHeader, type SpeakerHeaderProps } from "./SpeakerHeader";
import { NEW_SPEAKER, speakerColor } from "./speakers";
import type { ClipSelection } from "./useClipSelection";
import { useTrackGestures, type TrackEdits } from "./useTrackGestures";
import { WordBlock } from "./WordBlock";
import { WordField, type EditedWord, type FieldStep } from "./WordField";
import { WordLabel } from "./WordLabel";

const SPEAKER_HEAD_W = 250;
const NARROW_SPEAKER_HEAD_W = 200;
/** Room kept for the floating field at the lanes' right end, px. */
const FIELD_W = 180;
/** The field starts this far above its row, px: 24 px above the block. */
const FIELD_RISE = 24 - WORD_TOP;
/** A turn at least this wide shows its text. */
const TURN_TEXT_PX = 26;
/** The shortest a turn is drawn, seconds. */
const TURN_MIN_S = 0.12;
/** A block dragged onto Add Speaker. */
const NEW_SPEAKER_COLOR = "var(--speaker-new)";

/**
 * The tracks' floating text field: on word `id`, or on a word not in the doc yet over `start`..`end`
 * of Speaker `label`: drawn (`draw`) or inserted after word `after` by the right-click menu (`insert`).
 */
export type LaneField =
  | ({ kind: "word" } & EditedWord)
  | { kind: "draw"; label: string; start: number; end: number }
  | { kind: "insert"; label: string; start: number; end: number; after: string };

type Props = TrackEdits & {
  words: readonly Word[];
  turns: readonly Turn[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  /** What the Speakers' headers need; `null` without a transcript: there are no Speaker rows then, and no Add Speaker. */
  speakers: SpeakerHeaderProps | null;
  selection: ClipSelection;
  /** The editor has little width: the headers are narrower, and a suggestion there has no percentage. */
  narrow: boolean;
  /** The floating text field, at its block; `null`: none. */
  field: LaneField | null;
  onFieldDone: (text: string | null, step: FieldStep) => void;
  editable: boolean;
  /** 0: not known. The tracks stay blank then. */
  duration: number;
  laughter: readonly Laughter[];
  /** The clip's waveform, `null` while it is worked out; without a file (or its sound) there is no Audio (`audio`). */
  waveform: WaveformTiles | null;
  audio: boolean;
};

/**
 * The clip as named tracks: one per Speaker, with its turns and its words as blocks, then Add
 * Speaker, Audio, Laughter (read-only) and a strip of the whole clip. Zoomed out, a turn shows its
 * text and its words are a thin strip below (`turnsShowText`). Zoomed in, a word too narrow for its
 * text has a label above or below its block (`placeWordLabels`). The pointer is `useTrackGestures`';
 * what a drag would do shows live. The wheel zooms around the pointer, Shift+wheel, a sideways swipe
 * and the strip pan, and the view follows playback (`laneView.ts`).
 *
 * Turns and words lie on one sheet as wide as the zoom makes the whole clip, placed in % of it: a
 * pan or a zoom moves the sheet and leaves them alone.
 */
export function SpeakerTracks({
  words,
  turns,
  labels,
  nameOf,
  speakers,
  selection,
  narrow,
  field,
  onFieldDone,
  editable,
  duration,
  laughter,
  waveform,
  audio,
  ...edits
}: Props) {
  const { selected, range } = selection;
  const headWidth = narrow ? NARROW_SPEAKER_HEAD_W : SPEAKER_HEAD_W;
  const rowsRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const viewStart = useClipLaneView((s) => s.start);
  const viewEnd = useClipLaneView((s) => s.end);
  const view = useMemo(() => ({ start: viewStart, end: viewEnd }), [viewStart, viewEnd]);
  const drawn = width > 0 && duration > 0 && viewEnd > viewStart;
  const toX = (t: number) => timeToPx(view, width, t);
  const pct = (s: number) => `${(s / duration) * 100}%`;
  // Rounded, as a pan changes the last digits of the span: the labels are only placed again after a zoom.
  const pxPerSecond = drawn ? Math.round((width / spanOf(view)) * 1e6) / 1e6 : 0;
  const far = turnsShowText(pxPerSecond);
  const rowOf = (label: string) => labels.indexOf(label);
  const rows = speakerRows(labels.length);
  const gestures = useTrackGestures({ ...edits, words, turns, labels, rows, rowsRef, headWidth, selection, editable, duration });
  const { boundary, retime, moving, drawing, marquee } = gestures;

  // New tracks show the whole clip; then the view follows the clip's length and the lanes' width.
  useLayoutEffect(() => resetLane(), []);
  useLayoutEffect(() => setLaneSize(duration, width), [duration, width]);
  const onWheel = (intent: WheelIntent, x: number) => {
    const { start, end, width } = useClipLaneView.getState();
    if (duration <= 0 || end <= start || width <= 0) return;
    if ("pan" in intent) panLane((intent.pan * (end - start)) / width);
    else zoomLaneAround(intent.zoom, pxToTime({ start, end }, width, x));
  };

  const dragged = useRef(false);
  useLayoutEffect(() => {
    dragged.current = retime !== null || moving !== null;
  }, [retime, moving]);
  // Playing resumes following, and the view pages along with the playhead.
  useEffect(
    () =>
      useClipPlayback.subscribe((s, prev) => {
        if (s.playing && !prev.playing) lanePlaying();
        if (!s.playing || s.t === prev.t) return;
        const looping = isLooping();
        // The view stays put under an edge that is dragged while its word repeats.
        if (!looping || !dragged.current) laneFollowTick(s.t, looping);
      }),
    [],
  );

  const boundaries = useMemo(() => turnBoundaries(turns), [turns]);
  const current = new Set(useCurrentWordIds(words));
  /** The words as they are drawn. While a block or an edge is dragged: with the times and Speakers they would get, or `blocked` with no room. */
  const { shown, blocked } = useMemo(() => {
    if (retime) {
      const spans = new Map(planStretch(words, retime.ids, retime.edge, retime.t, duration).map((c) => [c.id, c]));
      return { shown: words.map((w) => ({ ...w, ...spans.get(w.id) })), blocked: false };
    }
    if (!moving) return { shown: words, blocked: false };
    const label = moving.row === null ? null : (labels[moving.row] ?? NEW_SPEAKER);
    const shift = planGroupMove(words, moving.ids, moving.dt, label, duration);
    const move = (w: Word) => ({ ...w, start: w.start + (shift ?? 0), end: w.end + (shift ?? 0), speaker: label ?? w.speaker });
    return { shown: words.map((w) => (moving.ids.includes(w.id) ? move(w) : w)), blocked: shift === null };
  }, [words, labels, duration, retime, moving]);
  // The loop plays the selection as it is drawn. An edge dragged on another word is about that one, which the drop selects.
  const looped = useMemo(() => {
    const ids = retime && !retime.ids.some((id) => selected.has(id)) ? new Set(retime.ids) : selected;
    return shown.filter((w) => ids.has(w.id));
  }, [shown, retime, selected]);
  useEffect(() => setLoopSpan(looped.length > 0 ? spanOfWords(looped) : null, looped.map((w) => w.id).sort().join()), [looped]);
  useEffect(() => () => setLoopSpan(null), []);
  /** The words a drag of a selection's outer edge stretches; none for one word's edge. */
  const stretched = retime && retime.ids.length > 1 ? retime.ids : [];
  const measure = useTextMeasure();
  const wordLabels = useMemo(
    () => (far || pxPerSecond === 0 ? new Map<string, never>() : placeWordLabels(shown, { pxPerSecond, duration }, measure)),
    [far, shown, pxPerSecond, duration, measure],
  );
  const ontoNew = moving?.row === labels.length;
  const heights = addRowHeights(ontoNew, audio);
  /** Where a block lies in row `r`; one past the last is Add Speaker, grown to a row's height then. */
  const blockBox = (r: number) => ({ top: rows.rowTop(r) + WORD_TOP, height: WORD_H });

  /** The row of a word as it is drawn: one dragged to a new Speaker is on Add Speaker. */
  const shownRow = (label: string) => (label === NEW_SPEAKER ? labels.length : rowOf(label));

  /** The block the floating field belongs to: the word being edited, or the span being drawn (no text yet). */
  const fieldBlock = !field
    ? null
    : field.kind === "word"
      ? (words.find((u) => u.id === field.id) ?? null)
      : { id: "", text: "", start: field.start, end: field.end, speaker: field.label };
  const fieldAt = fieldBlock?.start;
  const fieldEnd = fieldBlock?.end;
  const fieldRow = fieldBlock ? rowOf(fieldBlock.speaker) : -1;
  useLayoutEffect(() => {
    if (fieldAt === undefined || fieldEnd === undefined) return;
    revealHiddenWord({ start: fieldAt, end: fieldEnd });
    revealRow(rowsRef.current, fieldRow);
  }, [fieldAt, fieldEnd, fieldRow]);
  // The one word selected may be on a row that is scrolled out of sight (J and K, or a click in the transcript).
  // A row that shows in part stays where it is, so that nothing moves under a double-click.
  const onlySelected = selected.size === 1 ? words.find((w) => selected.has(w.id)) : undefined;
  const selectedRow = onlySelected ? rowOf(onlySelected.speaker) : -1;
  useLayoutEffect(() => revealRow(rowsRef.current, selectedRow, true), [onlySelected?.id, selectedRow]);
  /** A word drawn, not saved yet: while dragging, then with its field. */
  const draft = drawing ?? (field && field.kind !== "word" ? field : null);

  return (
    <TrackFrame
      {...gestures.handlers}
      headWidth={headWidth}
      width={width}
      onWidth={setWidth}
      onWheel={onWheel}
      corner={duration > 0 && <Clock />}
      ruler={drawn && <Ticks view={view} width={width} duration={duration} />}
      over={
        drawn && (
          <>
            {range && range.id === undefined && !range.ids && (
              <div className="sl-selection" style={{ left: toX(range.a), width: toX(range.b) - toX(range.a) }} />
            )}
            <Playhead view={view} width={width} duration={duration} />
          </>
        )
      }
      strip={
        <TrackStrip
          label="Whole clip"
          duration={duration}
          view={{ start: view.start, end: Math.min(view.end, duration) }}
          width={width}
          onPan={(v) => scrollLaneTo(v.start)}
          onClick={edits.onSeek}
        >
          {drawn && (
            <>
              <TurnBars turns={turns} labels={labels} duration={duration} />
              <Playhead view={{ start: 0, end: duration }} width={width} duration={duration} />
            </>
          )}
        </TrackStrip>
      }
    >
      {speakers && (
        <div className="sl-rows">
          {labels.map((l, i) => (
            <Track key={l} name={nameOf(l)} height={ROW_H} className="speaker-track" header={<SpeakerHeader {...speakers} label={l} index={i} narrow={narrow} />}>
              {null}
            </Track>
          ))}
          <Track
            name="Add Speaker"
            height={heights.add}
            className={`speaker-add ${ontoNew ? "is-over" : moving ? "is-ready" : ""}`}
            header={
              <button
                type="button"
                disabled={!editable}
                title="A Speaker for a voice Scribe missed. Words dropped on this row get a new Speaker too."
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => speakers.apply(addSpeaker)}
              >
                <UserRoundPlus size={14} aria-hidden /> Add Speaker
              </button>
            }
          >
            {/* Gone once the words are over the row, where it would run through their labels. */}
            {moving && !ontoNew && <span className="speaker-add-hint">Drop here for a new Speaker</span>}
          </Track>
          <div className={`sl-layer ${far ? "is-far" : ""}`} ref={rowsRef} style={{ height: rows.rowsEnd + heights.add }}>
            {drawn && (
              <div className="sl-sheet" style={{ left: toX(0), width: duration * pxPerSecond }}>
                {turns.map((tu, k) => (
                  <TurnBlock
                    key={k}
                    index={k}
                    turn={tu}
                    name={nameOf(tu.speaker)}
                    left={pct(tu.start)}
                    width={pct(Math.max(TURN_MIN_S, tu.end - tu.start))}
                    top={rows.rowTop(rowOf(tu.speaker))}
                    showText={far && (tu.end - tu.start) * pxPerSecond >= TURN_TEXT_PX && !tu.words.some((w) => stretched.includes(w.id) || moving?.ids.includes(w.id))}
                  />
                ))}
                {shown.map((w) => {
                  const row = shownRow(w.speaker);
                  const lifted = moving?.ids.includes(w.id) === true;
                  const retiming = retime?.id === w.id;
                  const raised = retiming || stretched.includes(w.id);
                  return (
                    <WordBlock
                      key={w.id}
                      id={w.id}
                      text={w.text}
                      start={w.start}
                      end={w.end}
                      left={(w.start / duration) * 100}
                      width={((w.end - w.start) / duration) * 100}
                      {...blockBox(row)}
                      inside={!far || lifted || raised ? wordBlockText(w, (w.end - w.start) * pxPerSecond, measure, retiming) : null}
                      color={row < labels.length ? speakerColor(labels[row]) : NEW_SPEAKER_COLOR}
                      unsure={w.unsure}
                      added={w.added === true}
                      selected={selected.has(w.id)}
                      current={current.has(w.id)}
                      retiming={raised}
                      moving={lifted}
                      blocked={lifted && blocked}
                    />
                  );
                })}
                {shown.map((w) => {
                  const wordLabel = wordLabels.get(w.id);
                  // The text field has the word being edited; the others keep their place meanwhile.
                  if (!wordLabel || (field?.kind === "word" && field.id === w.id)) return null;
                  const middle = (w.start + w.end) / 2;
                  return (
                    <WordLabel
                      key={w.id}
                      id={w.id}
                      text={w.text}
                      middle={(middle / duration) * 100}
                      offset={Math.round((wordLabel.left - middle * pxPerSecond) * 10) / 10}
                      top={wordLabelTop(wordLabel.line, blockBox(shownRow(w.speaker)))}
                      unsure={w.unsure}
                      selected={selected.has(w.id)}
                      current={current.has(w.id)}
                      moving={moving?.ids.includes(w.id) === true}
                    />
                  );
                })}
                {boundaries.map(({ i, a, b, at }) => {
                  const ra = rowOf(a.speaker);
                  const rb = rowOf(b.speaker);
                  const dragging = boundary?.i === i;
                  const top = Math.min(ra, rb);
                  // The line crosses the rows between the two Speakers, but only grips in their own rows
                  // take the pointer, so it never covers another Speaker's words.
                  return (
                    <div
                      key={`b${i}`}
                      className={`sl-boundary ${dragging ? "dragging" : ""}`}
                      title="Drag to move words across this turn boundary"
                      style={{ left: pct(dragging ? boundary.t : at), top: top * ROW_H + 3, height: (Math.abs(ra - rb) + 1) * ROW_H - 6 }}
                    >
                      {[ra, rb].map((r) => (
                        <span key={r} data-boundary={i} className="sl-boundary-grip" style={{ top: (r - top) * ROW_H, height: ROW_H - 6 }} />
                      ))}
                    </div>
                  );
                })}
                {marquee && (
                  <div
                    className="sl-marquee"
                    style={{
                      left: pct(Math.min(marquee.a, marquee.b)),
                      width: pct(Math.abs(marquee.b - marquee.a)),
                      top: Math.min(marquee.y0, marquee.y1),
                      height: Math.abs(marquee.y1 - marquee.y0),
                    }}
                  />
                )}
                {draft && (
                  <div
                    className="sl-draft"
                    style={{ left: pct(draft.start), width: `max(2px, ${pct(draft.end - draft.start)})`, ...blockBox(rowOf(draft.label)), background: speakerColor(draft.label) }}
                  />
                )}
              </div>
            )}
            {drawn && fieldBlock && field && (
              <div
                className="sl-field"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
                // Above its block; below it in the first row, which has the ruler above.
                style={{ left: Math.max(0, Math.min(toX(fieldBlock.start), width - FIELD_W)), top: rowOf(fieldBlock.speaker) > 0 ? rows.rowTop(rowOf(fieldBlock.speaker)) - FIELD_RISE : WORD_TOP + WORD_H + 2 }}
              >
                {/* A new element per target, so Tab onto the next word starts a fresh field. */}
                <WordField
                  key={field.kind === "word" ? field.id : `${field.kind}:${field.label}:${field.start}`}
                  text={fieldBlock.text}
                  typed={field.kind === "word" ? field.typed : undefined}
                  onDone={onFieldDone}
                  label="Edit word on its track"
                  className="sl-field-input"
                />
              </div>
            )}
          </div>
        </div>
      )}
      {audio && (
        <Track name="Audio" height={heights.wave} className={`clip-track ${ontoNew ? "is-squeezed" : ""}`}>
          {drawn && waveform && <Wave tiles={waveform} view={view} width={width} height={heights.wave - 1} />}
        </Track>
      )}
      <Track
        name="Laughter"
        height={LAUGH_H}
        className="clip-track"
        header={
          <span className="track-name" title="Laughter that Fireshare heard; it is not editable">
            <Laugh size={12} aria-hidden /> Laughter
          </span>
        }
      >
        {drawn &&
          laughter.map((l, k) => (
            <div key={k} className="sl-laugh" title="Laughter (not editable)" style={{ left: toX(l.start), width: Math.max(2, toX(l.end) - toX(l.start)) }} />
          ))}
      </Track>
      {/* What Add Speaker grows into when there is no Audio track to give up room (`addRowHeights`). */}
      {speakers && heights.spare > 0 && <div className="sl-spare" style={{ height: heights.spare }} />}
    </TrackFrame>
  );
}

/** Scrolls the tracks as little as it takes to show a Speaker's whole row with a field above it; with `hidden`, only if none of the row shows. */
function revealRow(layer: HTMLElement | null, row: number, hidden = false) {
  const scroller = layer?.closest(".tracks-scroll");
  if (!layer || !scroller || row < 0) return;
  const seen = scroller.getBoundingClientRect();
  const top = layer.getBoundingClientRect().top + speakerRows(row).rowsEnd;
  const bottom = top + ROW_H;
  if (hidden && bottom > seen.top && top < seen.bottom) return;
  if (bottom > seen.bottom) scroller.scrollTop += bottom - seen.bottom;
  else if (top - FIELD_RISE < seen.top) scroller.scrollTop += top - FIELD_RISE - seen.top;
}

/** The playhead's time, in the ruler's header. */
function Clock() {
  const t = useClipPlayback((s) => formatTimecode(s.t, 1));
  return <span className="timeline-clock num">{t}</span>;
}

/** Its own component, so only the line re-renders while the clip plays. */
function Playhead({ view, width, duration }: { view: LaneView; width: number; duration: number }) {
  const t = useClipPlayback((s) => s.t);
  return <PlayheadLine x={timeToPx(view, width, Math.min(Math.max(t, 0), duration))} width={width} />;
}

type TurnProps = { index: number; turn: Turn; name: string; left: string; width: string; top: number; showText: boolean };

/** A turn: a faint ground behind its words (a click between them selects it), with its text while the words have no room for theirs. */
const TurnBlock = memo(function TurnBlock({ index, turn, name, left, width, top, showText }: TurnProps) {
  const text = turn.words.map((w) => w.text).join(" ");
  return (
    <>
      <div data-turn={index} className="sl-turn" title={`${name} · ${text}`} style={{ left, width, top: top + 2, height: ROW_H - 5, background: speakerColor(turn.speaker) }} />
      {showText && (
        <div className="sl-turn-text" style={{ left, width, top: top + WORD_TOP - 3 }}>
          {text}
        </div>
      )}
    </>
  );
});

/** Every turn of the clip in its Speaker's colour, a line per Speaker. */
const TurnBars = memo(function TurnBars({ turns, labels, duration }: { turns: readonly Turn[]; labels: readonly string[]; duration: number }) {
  const line = 80 / Math.max(1, labels.length);
  return turns.map((tu, k) => (
    <div
      key={k}
      className="sl-turn-bar"
      style={{
        left: `${(tu.start / duration) * 100}%`,
        width: `${((tu.end - tu.start) / duration) * 100}%`,
        top: `${10 + line * labels.indexOf(tu.speaker)}%`,
        height: `${Math.min(line * 0.8, 14)}%`,
        background: speakerColor(tu.speaker),
      }}
    />
  ));
});
