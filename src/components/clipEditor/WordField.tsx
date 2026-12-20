import { useRef, type CSSProperties } from "react";
import { textOnBlur } from "../../lib/correctionModel";

/** Which word Tab (1) or Shift+Tab (−1) asks to edit next; 0: none. */
export type FieldStep = -1 | 0 | 1;

type Props = {
  /** The text the field starts with; "changed" is measured against it. */
  text: string;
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
 * the next / previous word. An empty text deletes the word, extra words go after it (`editWord`).
 */
export function WordField({ text, onDone, label = "Edit word", className = "transcript-word-input", style }: Props) {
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
      defaultValue={text}
      aria-label={label}
      style={{ width: `${Math.max(4, text.length + 2)}ch`, ...style }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(textOnBlur(text, e.currentTarget.value))}
      onKeyDown={(e) => {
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
