import { useMemo, type CSSProperties } from "react";
import { Check, Repeat2 } from "lucide-react";
import type { Gag, HighlightRecord } from "../../bindings";
import { ICON_PX, blocksHeight, inSight, joiningLines, layOut, titleWidth } from "../../lib/blockLayout";
import { formatTimecode } from "../../lib/format";
import { gagOf, highlightedGag } from "../../lib/gagList";
import type { LaneView } from "../../lib/laneGeometry";
import { outerBounds } from "../../lib/suggestions";
import { selectHighlight, selectSegment, shownSegments, useHighlights } from "../../state/highlights";
import { useView } from "../../state/view";
import { KIND_ICON, kindColour, kindFill } from "../ui/kinds";
import { Block } from "./Block";
import { useTextWidths } from "./useTextWidths";

const NO_GAGS: readonly Gag[] = [];

const statusOf = (r: HighlightRecord) => (r.status === "kept" ? "kept" : "pending");

type Props = {
  sessionId: string;
  /** The pending and kept ones, in time order. */
  records: readonly HighlightRecord[];
  view: LaneView;
  width: number;
  /** How many rows their titles stack into. */
  rows: number;
};

/** The suggestions and highlights as blocks in their kind's colour: pending outlined, kept filled. */
export function HighlightsLane({ sessionId, records, view, width, rows }: Props) {
  const gags = useHighlights((s) => (s.id === sessionId && s.state.kind === "ready" ? s.state.listing.gags : NO_GAGS));
  const selectedId = useHighlights((s) => s.selectedId);
  const gagId = useHighlights((s) => s.selectedGagId);
  // What `shownSegments` reads: a suggestion's segments as the dev trims them.
  useHighlights((s) => s.draft);
  useHighlights((s) => s.edits);
  useView((s) => s.inS);
  useView((s) => s.outS);
  useView((s) => s.selectionSeq);
  const textWidths = useTextWidths(useMemo(() => records.map((r) => r.title), [records]));
  const ofGag = useMemo(() => new Map(records.map((r) => [r.id, gagOf(gags, r.id)])), [records, gags]);

  const items = records.map((r, i) => ({
    segments: shownSegments(r),
    titleW: titleWidth(textWidths[i], ofGag.get(r.id) ? 2 : 1),
  }));
  const laid = layOut(items, { view, width }, rows);
  const members = highlightedGag(gags, selectedId, gagId)?.members;
  return (
    <div className="blocks-lane">
      {members && (
        <svg className="gag-line" width={width} height={blocksHeight(rows)} aria-hidden>
          {joiningLines(laid.filter((b) => members.includes(records[b.index].id)), width).map(([a, b], i) => (
            <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
          ))}
        </svg>
      )}
      {inSight(laid, width).map((block) => {
        const r = records[block.index];
        const { segments } = items[block.index];
        const gag = ofGag.get(r.id);
        const Icon = r.status === "kept" ? Check : KIND_ICON[r.kind];
        const kind = r.kind[0].toUpperCase() + r.kind.slice(1);
        const { startS, endS } = outerBounds({ segments });
        return (
          <Block
            key={r.id}
            block={block}
            className={`highlight-block is-${statusOf(r)} ${members?.includes(r.id) ? "in-gag" : ""}`}
            style={{ "--kind": kindColour(r.kind), "--fill": kindFill(r.kind) } as CSSProperties}
            tip={`${r.title}\n${kind} · rank ${r.rank} of 5 · ${statusOf(r)}${gag ? `\nRunning gag: ${gag.title}` : ""}`}
            label={`${r.title}, ${kind}, ${statusOf(r)}, ${formatTimecode(startS)}–${formatTimecode(endS)}`}
            selected={r.id === selectedId}
            icons={
              <>
                <Icon size={ICON_PX} aria-hidden />
                {gag && <Repeat2 size={ICON_PX} aria-hidden />}
              </>
            }
            title={r.title}
            onPick={(segment) => {
              // A segment of the selected one becomes the in/out selection; anything else selects all of it.
              if (r.id === selectedId && segment !== null && segments.length > 1) selectSegment(r, segment);
              else selectHighlight(r);
            }}
          />
        );
      })}
    </div>
  );
}
