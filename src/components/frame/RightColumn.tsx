import type { PreviewInfo, SessionDetail } from "../../bindings";
import { LIMITS, useUi } from "../../state/ui";
import type { Analysis } from "../editor/useAnalysis";
import { ExportPanel } from "../inspector/ExportPanel";
import { HighlightsPanel } from "../inspector/HighlightsPanel";
import { Splitter } from "../ui/Splitter";

type Props = {
  detail: SessionDetail;
  /** `null` for an empty recording, which only has Info. */
  analysis: Analysis | null;
  preview: PreviewInfo | null;
};

/**
 * Highlights / Moments above Export / Info, with the divider beside them. Closed, it stays mounted:
 * the shortcuts of its panels work and the export form keeps its state.
 */
export function RightColumn({ detail, analysis, preview }: Props) {
  const open = useUi((s) => s.rightOpen);
  const width = useUi((s) => s.rightWidth);
  const folded = useUi((s) => s.exportFolded);
  const exportHeight = useUi((s) => s.exportHeight);
  const set = useUi((s) => s.set);
  return (
    <>
      {open && (
        <Splitter
          axis="x"
          invert
          label="Resize the right column"
          value={width}
          min={LIMITS.rightWidth[0]}
          max={LIMITS.rightWidth[1]}
          onChange={(rightWidth) => set({ rightWidth })}
        />
      )}
      <div className="column column-right" style={{ width }} hidden={!open}>
        {analysis && (
          <>
            <HighlightsPanel detail={detail} analysis={analysis} />
            {folded ? (
              <div className="panel-gap" />
            ) : (
              <Splitter
                axis="y"
                invert
                label="Resize Export"
                value={exportHeight}
                min={LIMITS.exportHeight[0]}
                max={Math.min(LIMITS.exportHeight[1], Math.round(window.innerHeight * 0.6))}
                onChange={(v) => set({ exportHeight: v })}
              />
            )}
          </>
        )}
        <ExportPanel detail={detail} preview={preview} hasMedia={analysis !== null} />
      </div>
    </>
  );
}
