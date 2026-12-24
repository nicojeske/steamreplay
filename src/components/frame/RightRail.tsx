import type { ReactNode } from "react";
import { Info, Laugh, Scissors, Sparkles } from "lucide-react";
import { shownPanels, toggleRightPanel, type RightPanel } from "../../state/panels";
import { useUi } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { Rail, RailButton } from "./Rail";

/** Each icon opens its panel in the right column; a lit one closes the column. An empty recording only has Info. */
export function RightRail({ hasMedia }: { hasMedia: boolean }) {
  const { exportFolded } = useFit();
  const shown = shownPanels({ ...useUi(), exportFolded }, hasMedia);
  const button = (panel: RightPanel, label: string, icon: ReactNode) => (
    <RailButton
      side="right"
      label={label}
      icon={icon}
      lit={shown.includes(panel)}
      unavailable={!hasMedia && panel !== "info" ? "this recording is empty" : undefined}
      onClick={() => toggleRightPanel(panel, hasMedia)}
    />
  );
  return (
    <Rail side="right">
      {button("highlights", "Highlights", <Sparkles size={18} />)}
      {button("moments", "Moments", <Laugh size={18} />)}
      <hr />
      {button("export", "Export", <Scissors size={18} />)}
      {button("info", "Info", <Info size={18} />)}
    </Rail>
  );
}
