import { useCallback, useMemo, useState } from "react";
import { idsRange, selectedIds, toggleWord, wordRange, type Range, type Turn, type Word } from "../../lib/correctionModel";
import { seekClip } from "./playback";

/** The clip editor's selection and the ways to change it, which the lane, the panel and the keys share. */
export type ClipSelection = {
  /** Ids of the selected words. */
  selected: ReadonlySet<string>;
  /** What is selected: words, or a time range (which may be empty); `null`: nothing. */
  range: Range | null;
  /** Sets the selection, or clears it with `null`; `inTranscript`: words typed there. */
  onRange: (range: Range | null, inTranscript?: boolean) => void;
  /** Selects the turn's own words (never another Speaker's Crosstalk) and seeks to it. */
  onSelectTurn: (turn: Turn) => void;
  /** A click on a word, on the lane or (`inTranscript`) in the transcript, or (`byKey`) Tab onto it: selects it and seeks to it. */
  onSelectWord: (word: Word, inTranscript?: boolean, byKey?: boolean) => void;
  /** The selection is the word clicked, or the words typed, in the transcript: Enter edits it there, not on the lane. */
  inTranscript: boolean;
  /** Shift+click: adds the word to the selection or takes it out. */
  onToggleWord: (word: Word) => void;
  /** Selects exactly the words `ids` (a rectangle). */
  onSelectIds: (ids: string[]) => void;
};

export function useClipSelection(words: readonly Word[]): ClipSelection {
  const [{ range: rawRange, inTranscript }, setState] = useState<{ range: Range | null; inTranscript: boolean }>({ range: null, inTranscript: false });
  const setRawRange = useCallback((range: Range | null, inTranscript = false) => setState({ range, inTranscript }), []);
  const selected = useMemo(() => selectedIds(words, rawRange), [words, rawRange]);
  // A selection of words that are gone (an undo, a delete) is none; a time range may be empty.
  const range = rawRange && (rawRange.id !== undefined || rawRange.ids) && !selected.size ? null : rawRange;
  const onSelectTurn = useCallback(
    (tu: Turn) => {
      setRawRange(idsRange(words, tu.words.map((w) => w.id)));
      seekClip(tu.start);
    },
    [words, setRawRange],
  );
  const onSelectWord = useCallback((w: Word, inTranscript = false, byKey = false) => {
    setState({ range: wordRange(w), inTranscript });
    seekClip(w.start, w, byKey);
  }, []);
  const onToggleWord = useCallback((w: Word) => setState((s) => ({ range: toggleWord(words, s.range, w), inTranscript: false })), [words]);
  const onSelectIds = useCallback((ids: string[]) => setRawRange(idsRange(words, ids)), [words, setRawRange]);
  return { selected, range, inTranscript, onRange: setRawRange, onSelectTurn, onSelectWord, onToggleWord, onSelectIds };
}
