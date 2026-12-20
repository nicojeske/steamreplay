import { useEffect, useRef, useState } from "react";

type BarProps = { onClick: () => void };

/** A thin "+ line" target between two lines of the transcript; it shows on hover or keyboard focus. */
export function AddLineBar({ onClick }: BarProps) {
  return (
    <button type="button" className="add-line-bar" aria-label="Add a line here" onClick={onClick}>
      + line
    </button>
  );
}

type RowProps = {
  /** The Speakers in the order of the 1–9 keys. */
  labels: readonly string[];
  nameOf: (label: string) => string;
  /** The Speaker (`null`: a new one) and the typed text. */
  onDone: (label: string | null, text: string) => void;
  onCancel: () => void;
};

/**
 * The inline row of a new line: first the Speaker (1–9, N for a new one, or a click), then the
 * text. Enter saves, Esc cancels from either step; leaving the row cancels too.
 */
export function AddLineRow({ labels, nameOf, onDone, onCancel }: RowProps) {
  const [label, setPicked] = useState<string | null | undefined>(undefined); // undefined: not picked yet; null: a new Speaker
  const switching = useRef(false); // the Speaker step unmounts on a pick: that blur is no cancel
  const done = useRef(false);
  const pick = (l: string | null) => {
    switching.current = true;
    setPicked(l);
  };
  const cancel = () => {
    if (done.current) return;
    done.current = true;
    onCancel();
  };
  const choices = labels.slice(0, 9);
  const pickRef = useRef<HTMLDivElement>(null);
  useEffect(() => pickRef.current?.focus(), []);

  return (
    <div className="add-line-row">
      {label === undefined ? (
        <div
          className="add-line-pick"
          tabIndex={0}
          role="group"
          aria-label="Speaker of the new line"
          ref={pickRef}
          onBlur={() => !switching.current && cancel()}
          onKeyDown={(e) => {
            // The row owns its keys: 1–9 and N must not also move words to a Speaker.
            e.stopPropagation();
            if (e.key === "Escape") cancel();
            else if (/^[1-9]$/.test(e.key) && choices[Number(e.key) - 1]) {
              e.preventDefault();
              pick(choices[Number(e.key) - 1]);
            } else if (e.key === "n" || e.key === "N") {
              e.preventDefault();
              pick(null);
            }
          }}
        >
          <span className="muted">Speaker:</span>
          {choices.map((l, i) => (
            <button key={l} type="button" className="add-line-key" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(l)}>
              {i + 1} {nameOf(l)}
            </button>
          ))}
          <button type="button" className="add-line-key" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(null)}>
            N new
          </button>
        </div>
      ) : (
        <>
          <span className="add-line-speaker">{label === null ? "New Speaker" : nameOf(label)}</span>
          <input
            autoFocus
            className="add-line-text"
            aria-label="New line text"
            placeholder="Type the line"
            onBlur={cancel}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") cancel();
              else if (e.key === "Enter") {
                e.preventDefault();
                const text = e.currentTarget.value.trim();
                if (!text) return cancel();
                done.current = true;
                onDone(label, text);
              }
            }}
          />
        </>
      )}
    </div>
  );
}
