import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { LocateFixed, MoreHorizontal, Play, Trash2 } from "lucide-react";
import { overlapIndexes, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { Button } from "../ui/Button";
import { useCurrentWordIds } from "./playback";
import { AddLineBar, AddLineRow } from "./AddLine";
import { NEW_SPEAKER, speakerColor } from "./speakers";
import { WordField, type EditedWord } from "./WordField";

type Props = {
  words: readonly Word[];
  turns: readonly Turn[];
  nameOf: (label: string) => string;
  selected: ReadonlySet<string>;
  /** The Speakers in the order of the 1–9 keys. */
  labels: readonly string[];
  editable: boolean;
  onSelectTurn: (turn: Turn) => void;
  /** A click on a word, or Tab onto it from the field of the one beside it. */
  onSelectWord: (word: Word, byKey?: boolean) => void;
  /** The word whose text field is open here; a double-click, Enter or a letter opens it. */
  editing: EditedWord | null;
  setEditing: (word: EditedWord | null) => void;
  /** Moves the turn's words to Speaker `label`, or to a new Speaker with `null`. */
  onMoveTurn: (turn: Turn, label: string | null) => void;
  /** Enter in a word's field: an empty text deletes the word, extra words are inserted after it. */
  onEdit: (id: string, text: string) => void;
  /** The clip's end: a line added after the last line fills up to it (before the first, from second 0). */
  clipEnd: number;
  /** A new line of Speaker `label` (`null`: a new Speaker) spread over `from`..`to`. */
  onInsertLine: (label: string | null, text: string, from: number, to: number) => void;
  onDeleteLine: (ids: string[]) => void;
  /** Plays the clip from `from` to `to`. */
  onPlay: (from: number, to: number) => void;
};

/**
 * The turns as editable words, one line per turn: Speaker, time, text. A line that overlaps an
 * earlier one (Crosstalk) has a dashed edge. Every word being spoken is highlighted. The only part of the editor that
 * follows playback (the earliest current word); scrolling it by hand pauses that until "Follow
 * playback".
 */
export function TranscriptPanel({
  words,
  turns,
  nameOf,
  selected,
  labels,
  editable,
  onSelectTurn,
  onSelectWord,
  editing,
  setEditing,
  onMoveTurn,
  onEdit,
  clipEnd,
  onInsertLine,
  onDeleteLine,
  onPlay,
}: Props) {
  const currentIds = useCurrentWordIds(words);
  const current = useMemo(() => new Set(currentIds), [currentIds]);
  const currentId = currentIds[0] ?? null;
  const overIdx = useMemo(() => overlapIndexes(turns), [turns]);
  /** The words as the panel lists them, line by line: Tab in a word's field goes to the next. */
  const inPanelOrder = useMemo(() => turns.flatMap((tu) => tu.words), [turns]);
  const boxRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [adding, setAdding] = useState<{ index: number; from: number; to: number } | null>(null); // where a new line is being added

  const scrollTo = (id: string | null) => {
    const box = boxRef.current;
    const el = id && box ? box.querySelector<HTMLElement>(`[data-wid="${id}"]`) : null;
    if (!box || !el) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top + 8 || r.bottom > b.bottom - 40) box.scrollTop += r.top - b.top - box.clientHeight / 3;
  };
  /** The word just clicked: its own seek must not scroll, or a second click would land on another word. */
  const clicked = useRef<string | null>(null);
  useEffect(() => {
    if (clicked.current !== null && currentIds.includes(clicked.current)) return;
    clicked.current = null;
    if (follow) scrollTo(currentId);
  }, [currentId, currentIds, follow]);
  const stop = () => setFollow(false);

  // The slot before line `k` (`k === turns.length`: after the last): the "+ line" target, or the row being filled in.
  const lineSlot = (k: number) => {
    if (!editable) return null;
    if (adding?.index === k) {
      return (
        <AddLineRow
          labels={labels}
          nameOf={nameOf}
          onCancel={() => setAdding(null)}
          onDone={(label, text) => {
            setAdding(null);
            onInsertLine(label, text, adding.from, adding.to);
          }}
        />
      );
    }
    const from = k === 0 ? 0 : turns[k - 1].end;
    const to = k === turns.length ? clipEnd : turns[k].start;
    return <AddLineBar onClick={() => setAdding({ index: k, from, to: Math.max(from, to) })} />;
  };

  if (words.length === 0) return <p className="muted transcript-empty">No words in this transcript.</p>;

  return (
    <div className="transcript-wrap">
      <div
        ref={boxRef}
        className="transcript-scroll"
        onWheel={stop}
        onTouchMove={stop}
        onPointerDown={(e) => e.target === e.currentTarget && stop()}
        onKeyDown={(e) => ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) && stop()}
        tabIndex={-1}
      >
        {turns.map((tu, k) => {
          const over = overIdx[k] >= 0 ? turns[overIdx[k]].speaker : null;
          return (
            <Fragment key={k}>
              {lineSlot(k)}
              <div
                className={`transcript-turn ${over !== null ? "over" : ""}`}
                style={{ borderColor: speakerColor(tu.speaker) }}
                title={over !== null ? `Speaks over ${nameOf(over)}` : undefined}
              >
                <div className="transcript-turn-head">
                  <select
                    className="select turn-speaker"
                    aria-label={`Speaker of the turn at ${formatDuration(tu.start)}`}
                    title={`${nameOf(tu.speaker)}: move this turn to another Speaker`}
                    value={tu.speaker}
                    disabled={!editable}
                    onChange={(e) => {
                      const v = e.target.value;
                      e.currentTarget.blur();
                      onMoveTurn(tu, v === NEW_SPEAKER ? null : v);
                    }}
                  >
                    {labels.map((l) => (
                      <option key={l} value={l}>
                        {nameOf(l)}
                      </option>
                    ))}
                    <option value={NEW_SPEAKER}>New Speaker</option>
                  </select>
                  <LineMenu editable={editable} onPlay={() => onPlay(tu.start, tu.end)} onDelete={() => onDeleteLine(tu.words.map((w) => w.id))} />
                  <button type="button" className="link-button transcript-turn-seek" onClick={() => onSelectTurn(tu)} title="Select this turn and seek">
                    <span className="num faint">{formatDuration(tu.start)}</span>
                  </button>
                </div>
                <div className="transcript-words">
                  {tu.words.map((w) =>
                    editing?.id === w.id ? (
                      <WordField
                        key={w.id}
                        text={w.text}
                        typed={editing.typed}
                        onDone={(text, step) => {
                          // The neighbour is picked before the edit, so words a save inserts are skipped.
                          const to = step ? inPanelOrder[inPanelOrder.indexOf(w) + step] : undefined;
                          setEditing(to ? { id: to.id } : null);
                          if (text !== null) onEdit(w.id, text);
                          // Selected as well: what is typed after Enter is about the word edited last.
                          if (to) onSelectWord(to, true);
                        }}
                      />
                    ) : (
                      <span
                        key={w.id}
                        data-wid={w.id}
                        className={`transcript-word ${w.unsure ? "unsure" : ""} ${w.touched ? "edited" : ""} ${w.added ? "added" : ""} ${current.has(w.id) ? "current" : ""} ${selected.has(w.id) ? "selected" : ""}`}
                        title={w.unsure ? "Scribe was unsure about this word" : w.touched ? "Corrected" : undefined}
                        onClick={() => {
                          clicked.current = w.id;
                          onSelectWord(w);
                        }}
                        onDoubleClick={() => editable && setEditing({ id: w.id })}
                      >
                        {w.text}
                      </span>
                    ),
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}
        {lineSlot(turns.length)}
        <p className="faint transcript-note">Laughter has a track below; it is not editable.</p>
      </div>
      {!follow && (
        <Button
          size="sm"
          variant="primary"
          className="transcript-follow"
          icon={<LocateFixed size={14} />}
          onClick={() => {
            setFollow(true);
            scrollTo(currentId);
          }}
        >
          Follow playback
        </Button>
      )}
    </div>
  );
}

/** The ⋯ menu of a line: play it, or delete it. */
function LineMenu({ editable, onPlay, onDelete }: { editable: boolean; onPlay: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="line-menu" aria-label="Line menu" title="Line menu">
          <MoreHorizontal size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="popover menu" align="start" sideOffset={4} collisionPadding={8}>
          <DropdownMenu.Item className="menu-item" onSelect={onPlay}>
            <Play size={14} /> Play line
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item danger" disabled={!editable} onSelect={onDelete}>
            <Trash2 size={14} /> Delete line
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
