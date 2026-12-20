import { useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed } from "lucide-react";
import { overlapIndexes, textOnBlur, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { Button } from "../ui/Button";
import { useCurrentWordIds } from "./playback";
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
};

/**
 * The turns as editable words. A line that overlaps an earlier one (Crosstalk) is indented and
 * says whom it is "over". Every word being spoken is highlighted. The only part of the editor that
 * follows playback (the earliest current word); scrolling it by hand pauses that until "Follow
 * playback".
 */
export function TranscriptPanel({ words, turns, nameOf, suggestionOf, selected, labels, editable, onSelectTurn, onMoveTurn, onSeek, onEdit }: Props) {
  const currentIds = useCurrentWordIds(words);
  const current = useMemo(() => new Set(currentIds), [currentIds]);
  const currentId = currentIds[0] ?? null;
  const overIdx = useMemo(() => overlapIndexes(turns), [turns]);
  const boxRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);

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
            <div key={k} className={`transcript-turn ${over !== null ? "over" : ""}`} style={{ borderColor: speakerColor(tu.speaker) }}>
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
                      className={`transcript-word ${w.unsure ? "unsure" : ""} ${w.touched ? "edited" : ""} ${current.has(w.id) ? "current" : ""} ${selected.has(w.id) ? "selected" : ""}`}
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
          );
        })}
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
