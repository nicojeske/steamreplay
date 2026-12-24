import type { ReactNode } from "react";
import { LIMITS, useUi } from "../../state/ui";
import { Splitter } from "../ui/Splitter";

/**
 * Highlights / Moments above Export / Info, with the divider beside them; `top` is `null` for an
 * empty recording, which only has Info. Closed, it stays mounted: the shortcuts of its panels work
 * and the export form keeps its state.
 */
export function RightColumn({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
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
        {top && (
          <>
            {top}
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
        {bottom}
      </div>
    </>
  );
}
