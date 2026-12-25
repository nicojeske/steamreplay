// PROTOTYPE, throwaway. Question: how should a word whose block is too narrow for its text be readable?
// Three ways on the clip editor's Speaker tracks, `?words=A|B|C` (0: as today), switched in the bar below.
import { useEffect, useMemo } from "react";
import type { Word } from "../../lib/correctionModel";
import type { LaneView } from "../../lib/laneGeometry";
import { speakerColor } from "../../components/clipEditor/speakers";
import { useSmallWords } from "./state";
import "./smallWords.css";

const PAD = 3;
const widths = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null = null;
let font = "";
/** Px the text takes in a block (`--text-xs`, 500). */
export function textWidth(text: string): number {
  const now = `500 11.5px ${getComputedStyle(document.body).fontFamily}`;
  if (now !== font) {
    font = now;
    widths.clear();
  }
  let w = widths.get(text);
  if (w === undefined) {
    ctx ??= document.createElement("canvas").getContext("2d")!;
    ctx.font = font;
    widths.set(text, (w = Math.ceil(ctx.measureText(text).width)));
  }
  return w;
}
// The first widths may be measured with the fallback font.
void document.fonts.ready.then(() => widths.clear());

export const fits = (text: string, blockPx: number) => textWidth(text) + 2 * PAD <= blockPx;

type Box = { top: number; height: number };
type Props = {
  /** With the spans a drag would give them. */
  words: readonly Word[];
  view: LaneView;
  pxPerSecond: number;
  far: boolean;
  boxOf: (w: Word) => Box;
  current: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  hovered: string | null;
  /** The word whose text field is open: it needs nothing else. */
  editing: string | null;
};

type Label = { w: Word; left: number; tier: "above" | "below" };

/** A: every word that doesn't fit gets a label above or below its block, where it still touches the block. */
function placeLabels(words: readonly Word[], pps: number): Label[] {
  const out: Label[] = [];
  const ends = new Map<string, { above: number; below: number }>();
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    const [x, right] = [w.start * pps, w.end * pps];
    if (fits(w.text, right - x)) continue;
    const tw = textWidth(w.text) + 4;
    const end = ends.get(w.speaker) ?? { above: -Infinity, below: -Infinity };
    ends.set(w.speaker, end);
    const ideal = Math.max(0, (x + right) / 2 - tw / 2);
    const at = { above: Math.max(ideal, end.above), below: Math.max(ideal, end.below) };
    const tier = at.above <= at.below ? "above" : "below";
    if (at[tier] > Math.max(right, x + 2) - 1) continue;
    end[tier] = at[tier] + tw + 2;
    out.push({ w, left: at[tier], tier });
  }
  return out;
}

export function SmallWords({ words, view, pxPerSecond: pps, far, boxOf, current, selected, hovered, editing }: Props) {
  const way = useSmallWords((s) => s.way);
  const inView = (w: Word) => w.end >= view.start && w.start <= view.end;
  const labels = useMemo(() => (way === "A" && !far ? placeLabels(words, pps) : []), [way, far, words, pps]);

  /** C: the start of the same Speaker's next word, in seconds. */
  const next = useMemo(() => {
    const starts = new Map<string, number>();
    const seen = new Map<string, number>();
    for (const w of [...words].sort((a, b) => b.start - a.start)) {
      starts.set(w.id, seen.get(w.speaker) ?? Infinity);
      seen.set(w.speaker, w.start);
    }
    return starts;
  }, [words]);

  const shown = far ? [] : words.filter(inView);
  const small = shown.filter((w) => !fits(w.text, (w.end - w.start) * pps));
  const bubbles = way === "B" ? small.filter((w) => w.id !== editing && (current.has(w.id) || w.id === hovered || (selected.size === 1 && selected.has(w.id)))) : [];

  const labelled = new Set(labels.map((l) => l.w.id));
  const read =
    way === "A" ? shown.filter((w) => fits(w.text, (w.end - w.start) * pps) || labelled.has(w.id)).length
    : way === "B" ? shown.length - small.length + bubbles.length
    : way === "C" ? shown.length - small.filter((w) => textWidth(w.text) + PAD > (next.get(w.id)! - w.start) * pps).length
    : shown.filter((w) => textWidth(w.text) + 12 <= (w.end - w.start) * pps).length;
  const all = shown.length;
  useEffect(() => useSmallWords.setState({ count: far ? null : { read, all }, pxPerSecond: pps }), [far, read, all, pps]);

  if (far) return null;
  const mark = (w: Word) => `${current.has(w.id) ? "is-now" : ""} ${w.unsure ? "is-unsure" : ""} ${selected.has(w.id) ? "is-selected" : ""}`;
  return (
    <>
      {labels.filter((l) => inView(l.w)).map(({ w, left, tier }) => {
        const box = boxOf(w);
        // The label is its word: a press on it does what one on the block does.
        return (
          <span key={w.id} data-word={w.id} className={`sw-label ${mark(w)}`} style={{ left, top: tier === "above" ? box.top - 15 : box.top + box.height + 1 }}>
            {w.text}
          </span>
        );
      })}
      {way === "C" &&
        small.map((w) => {
          const box = boxOf(w);
          const block = Math.max(2, (w.end - w.start) * pps);
          const room = Math.min((next.get(w.id)! - w.start) * pps, textWidth(w.text) + PAD + 2) - block;
          if (room <= 1) return null;
          return (
            <span key={w.id} className={`sw-rest ${mark(w)}`} style={{ left: w.start * pps + block, top: box.top, width: room, height: box.height, lineHeight: `${box.height}px` }}>
              <span style={{ marginLeft: PAD - block }}>{w.text}</span>
            </span>
          );
        })}
      {bubbles.map((w) => {
        const box = boxOf(w);
        const below = box.top < 20;
        return (
          <span
            key={w.id}
            className={`sw-bubble ${below ? "is-below" : ""} ${mark(w)}`}
            style={{ left: ((w.start + w.end) / 2) * pps, top: below ? box.top + box.height + 5 : box.top - 27, borderColor: speakerColor(w.speaker) }}
          >
            {w.text}
          </span>
        );
      })}
    </>
  );
}
