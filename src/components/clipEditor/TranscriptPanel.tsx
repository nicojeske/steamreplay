import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { LocateFixed, MoreHorizontal, Play, Trash2 } from "lucide-react";
import { overlapIndexes, textOnBlur, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { Button } from "../ui/Button";
import { useCurrentWordIds } from "./playback";
import { AddLineBar, AddLineRow } from "./AddLine";
import { speakerColor } from "./speakers";

/** The turn menu's entry for a new Speaker; Speaker labels are never empty. */
const NEW_SPEAKER = "";

type Props = {
  words: readonly Word[];
  turns: readonly Turn[];
  nameOf: (label: string) => string;
  suggestionOf: (label: string) => string | null;
  selected: ReadonlySet<string>;
  /** The Speakers in the order of the 1–9 keys. */
  labels: readonly string[];
  editable: boolean;
  onSelectTurn: (turn: Turn) => void;
  /** Moves the turn's words to Speaker `label`, or to a new Speaker with `null`. */
  onMoveTurn: (turn: Turn, label: string | null) => void;
  onSeek: (t: number) => void;
  /** Enter in a word's field: an empty text deletes the word, extra words are inserted after it. */
  onEdit: (id: string, text: string) => void;
  /** The clip's start and end, the edges a line added before the first or after the last line fills. */
  clipStart: number;
  clipEnd: number;
  /** A new line of Speaker `label` (`null`: a new Speaker) spread over `from`..`to`. */
  onInsertLine: (label: string | null, text: string, from: number, to: number) => void;
  onDeleteLine: (ids: string[]) => void;
  /** Plays the clip from `from` to `to`. */
  onPlay: (from: number, to: number) => void;
};

/**
 * The turns as editable words. A line that overlaps an earlier one (Crosstalk) is indented and
 * says whom it is "over". Every word being spoken is highlighted. The only part of the editor that
 * follows playback (the earliest current word); scrolling it by hand pauses that until "Follow
 * playback".
 */
export function TranscriptPanel({
  words,
  turns,
  nameOf,
  suggestionOf,
  selected,
  labels,
  editable,
  onSelectTurn,
  onMoveTurn,
  onSeek,
  onEdit,
  clipStart,
  clipEnd,
  onInsertLine,
  onDeleteLine,
  onPlay,
}: Props) {
  const currentIds = useCurrentWordIds(words);
  const current = useMemo(() => new Set(currentIds), [currentIds]);
  const currentId = currentIds[0] ?? null;
  const overIdx = useMemo(() => overlapIndexes(turns), [turns]);
  const boxRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ index: number; from: number; to: number } | null>(null); // where a new line is being added

  const scrollTo = (id: string | null) => {
    const box = boxRef.current;
    const el = id && box ? box.querySelector<HTMLElement>(`[data-wid="${id}"]`) : null;
    if (!box || !el) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top + 8 || r.bottom > b.bottom - 40) box.scrollTop += r.top - b.top - box.clientHeight / 3;
  };
  useEffect(() => {
    if (follow) scrollTo(currentId);
  }, [currentId, follow]);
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
    const from = k === 0 ? clipStart : turns[k - 1].end;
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
          const suggestion = suggestionOf(tu.speaker);
          const over = overIdx[k] >= 0 ? turns[overIdx[k]].speaker : null;
          return (
            <Fragment key={k}>
              {lineSlot(k)}
              <div className={`transcript-turn ${over !== null ? "over" : ""}`} style={{ borderColor: speakerColor(tu.speaker) }}>
                <div className="transcript-turn-head">
                  <select
                    className="select speaker-select turn-speaker"
                    aria-label={`Speaker of the turn at ${formatDuration(tu.start, true)}`}
                    title="Move this turn to another Speaker"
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
                  {over !== null && <span className="muted transcript-turn-over">· over {nameOf(over)}</span>}
                  <button type="button" className="link-button transcript-turn-seek" onClick={() => onSelectTurn(tu)} title="Select this turn and seek">
                    {suggestion && <span className="suggestion-chip">{suggestion}</span>}
                    <span className="mono faint">{formatDuration(tu.start, true)}</span>
                  </button>
                  <LineMenu editable={editable} onPlay={() => onPlay(tu.start, tu.end)} onDelete={() => onDeleteLine(tu.words.map((w) => w.id))} />
                </div>
                <div className="transcript-words">
                  {tu.words.map((w) =>
                    editing === w.id ? (
                      <WordInput
                        key={w.id}
                        word={w}
                        onDone={(text) => {
                          setEditing(null);
                          if (text !== null) onEdit(w.id, text);
                        }}
                      />
                    ) : (
                      <span
                        key={w.id}
                        data-wid={w.id}
                        className={`transcript-word ${w.unsure ? "unsure" : ""} ${w.touched ? "edited" : ""} ${w.added ? "added" : ""} ${current.has(w.id) ? "current" : ""} ${selected.has(w.id) ? "selected" : ""}`}
                        title={w.unsure ? "Scribe was unsure about this word" : w.touched ? "Corrected" : undefined}
                        onClick={() => {
                          setEditing(w.id);
                          onSeek(w.start);
                        }}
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
        <p className="faint transcript-note">Laughter shows on the lane; it is not editable.</p>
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

/** Enter saves; Esc cancels; leaving the field saves what was typed if it changed. `onDone` runs once. */
function WordInput({ word, onDone }: { word: Word; onDone: (text: string | null) => void }) {
  const done = useRef(false);
  const finish = (text: string | null) => {
    // Enter unmounts the field, which can blur it again.
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <input
      autoFocus
      className="transcript-word-input"
      defaultValue={word.text}
      aria-label="Edit word"
      style={{ width: `${Math.max(4, word.text.length + 2)}ch` }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(textOnBlur(word.text, e.currentTarget.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
    />
  );
}
