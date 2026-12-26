import { useRef, type CSSProperties } from "react";
import { textOnBlur } from "../../lib/correctionModel";

/** Which word Tab (1) or Shift+Tab (−1) asks to edit next; 0: none. */
export type FieldStep = -1 | 0 | 1;

/** A word whose field is open; `typed`: the letter that opened it, which stands in place of its text. */
export type EditedWord = { id: string; typed?: string };

type Props = {
  /** The word's text, which the field starts with, selected; "changed" is measured against it. */
  text: string;
  /** Starts the field with this instead, the caret behind it. */
  typed?: string;
  /** Runs once: the text to save (`null`: nothing to save) and where to go next. */
  onDone: (text: string | null, step: FieldStep) => void;
  label?: string;
  className?: string;
  style?: CSSProperties;
};

/**
 * The word text field, in the Transcript panel and floating over a block on the lane: one component,
 * one set of rules (Fireshare's `WordField.js`, e0b3d6d9). Enter saves what was typed; leaving the
 * field (a click elsewhere) saves it only when it changed (`textOnBlur`), so typing is never dropped
 * and a stray blur is no check. Esc cancels. Tab / Shift+Tab save the way leaving does and ask for
 * the next / previous word. Ctrl+Enter, the key for the next clip, does nothing here. An empty text deletes the word, several words take its place (`editWord`).
 */
export function WordField({ text, typed, onDone, label = "Edit word", className = "transcript-word-input", style }: Props) {
  const done = useRef(false);
  const finish = (value: string | null, step: FieldStep = 0) => {
    // Enter unmounts the field, which can blur it again.
    if (done.current) return;
    done.current = true;
    onDone(value, step);
  };
  return (
    <input
      autoFocus
      className={className}
      defaultValue={typed ?? text}
      aria-label={label}
      // A new word can be longer than the one it replaces.
      style={{ width: `${Math.max(typed === undefined ? 4 : 12, text.length + 2)}ch`, ...style }}
      onFocus={(e) => {
        const field = e.currentTarget;
        if (typed === undefined) field.select();
        else field.setSelectionRange(field.value.length, field.value.length);
      }}
      onBlur={(e) => finish(textOnBlur(text, e.currentTarget.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return;
        if (e.key === "Enter") {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        } else if (e.key === "Tab") {
          e.preventDefault();
          finish(textOnBlur(text, e.currentTarget.value), e.shiftKey ? -1 : 1);
        }
      }}
    />
  );
}
