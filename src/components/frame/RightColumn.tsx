import type { ReactNode } from "react";
import { dragColumn, LIMITS } from "../../lib/windowFit";
import { useUi } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { Splitter } from "../ui/Splitter";

/**
 * Highlights / Moments above Export / Info, with the divider beside them; `top` is `null` for an
 * empty recording, which only has Info. Closed, it stays mounted: the shortcuts of its panels work
 * and the export form keeps its state.
 */
export function RightColumn({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  const open = useUi((s) => s.rightOpen);
  const fit = useFit();
  const set = useUi((s) => s.set);
  return (
    <>
      {open && (
        <Splitter
          axis="x"
          invert
          label="Resize the right column"
          value={fit.right}
          min={LIMITS.rightWidth[0]}
          max={fit.rightMax}
          onChange={(width) => set(dragColumn(fit, "right", width, useUi.getState()))}
        />
      )}
      <div className="column column-right" style={{ width: fit.right }} hidden={!open}>
        {top && (
          <>
            {top}
            {fit.exportFolded ? (
              <div className="panel-gap" />
            ) : (
              <Splitter
                axis="y"
                invert
                label="Resize Export"
                value={fit.exportHeight}
                min={LIMITS.exportHeight[0]}
                max={fit.exportMax}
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
