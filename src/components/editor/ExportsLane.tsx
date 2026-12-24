import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Popover } from "radix-ui";
import { Link } from "lucide-react";
import { ICON_PX, inSight, layOut, titleWidth } from "../../lib/blockLayout";
import { gapsBetween, joinedLength } from "../../lib/cuts";
import { markKey, markName, markProgress, reachedS, type LaneMark } from "../../lib/exportMarks";
import { formatTimecode } from "../../lib/format";
import { timeToPx, type LaneView } from "../../lib/laneGeometry";
import { useView } from "../../state/view";
import { Block } from "./Block";
import { MarkDetails } from "./MarkDetails";
import { useCoversHover } from "./timelineHover";
import { useTextWidths } from "./useTextWidths";

type Props = { marks: readonly LaneMark[]; sessionId: string; gameName: string; view: LaneView; width: number };

/** The clips exported from the recording as grey blocks; one that is still being made fills up. */
export function ExportsLane({ marks, sessionId, gameName, view, width }: Props) {
  /** The mark whose popover is open; `byKey`: opened with Enter, so the keyboard goes along. */
  const [open, setOpen] = useState<{ key: string; block: HTMLElement; byKey: boolean } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const inOrder = useMemo(() => [...marks].sort((a, b) => a.startS - b.startS), [marks]);
  const titles = useMemo(() => inOrder.map((m) => (m.kind === "pending" ? `${markProgress(m)} ${markName(m)}` : markName(m))), [inOrder]);
  const textWidths = useTextWidths(titles);

  // Panning or zooming moves the block away from its popover, so that closes.
  useEffect(() => {
    if (!open) return;
    const start = useView.getState();
    return useView.subscribe((s) => {
      if (s.viewStartS !== start.viewStartS || s.viewEndS !== start.viewEndS) setOpen(null);
    });
  }, [open]);

  // Read the mark again from the current list: the reload after an upload replaces the clip.
  const current = open ? (marks.find((m) => markKey(m) === open.key) ?? null) : null;
  useCoversHover(!!current);

  const shared = (m: LaneMark) => m.kind === "finished" && m.shared;
  const items = inOrder.map((m, i) => ({ segments: m.segments, titleW: titleWidth(textWidths[i], shared(m) ? 1 : 0) }));
  return (
    <Popover.Root open={!!current} onOpenChange={(o) => !o && setOpen(null)}>
      <Popover.Anchor virtualRef={anchor as RefObject<HTMLElement>} />
      <div className="blocks-lane exports-lane">
        {inSight(layOut(items, { view, width }, 1), width).map((block) => {
          const m = inOrder[block.index];
          const state = m.kind === "pending" ? markProgress(m) : m.shared ? "on Fireshare" : null;
          const details = [`${joinedLength(m.segments).toFixed(1)} s`, state].filter(Boolean).join(" · ");
          return (
            <Block
              key={markKey(m)}
              block={block}
              className={`export-block is-${m.kind}`}
              tip={`${markName(m)}\nExport · ${details}`}
              label={`Export ${markName(m)}, ${details}, ${formatTimecode(m.startS)}–${formatTimecode(m.endS)}`}
              filledTo={m.kind === "pending" ? timeToPx(view, width, reachedS(m.segments, m.fraction)) : undefined}
              icons={shared(m) && <Link size={ICON_PX} aria-hidden />}
              title={titles[block.index]}
              onPick={(_, e) => {
                useView.getState().setSelection(m.startS, m.endS, gapsBetween(m.segments));
                anchor.current = e.currentTarget;
                setOpen({ key: markKey(m), block: e.currentTarget, byKey: e.detail === 0 });
              }}
            />
          );
        })}
      </div>
      {current && (
        <Popover.Portal>
          <Popover.Content
            className="popover mark-popover"
            side="top"
            sideOffset={6}
            collisionPadding={8}
            onOpenAutoFocus={(e) => {
              if (!open?.byKey) e.preventDefault();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (open?.byKey) open.block.focus();
            }}
          >
            <MarkDetails mark={current} sessionId={sessionId} gameName={gameName} />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
