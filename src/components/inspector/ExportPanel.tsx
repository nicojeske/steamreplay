import type { PreviewInfo, SessionDetail } from "../../bindings";
import { openPanel, toggleExportFold } from "../../state/panels";
import { useUi, type BottomTab } from "../../state/ui";
import { useView } from "../../state/view";
import { useFit } from "../../state/windowFit";
import { Panel, type PanelTab } from "../frame/Panel";
import { ExportTab, MainExportButton } from "./ExportTab";
import { InfoTab } from "./InfoTab";
import { useExportForm } from "./useExportForm";

type Props = { detail: SessionDetail; preview: PreviewInfo | null; hasMedia: boolean };

/** The lower panel of the right column. An empty recording has Info alone, over the whole column. */
export function ExportPanel({ hasMedia, detail, preview }: Props) {
  const info: PanelTab<BottomTab> = { value: "info", label: "Info", keep: true, content: <InfoTab detail={detail} preview={preview} /> };
  if (!hasMedia) return <Panel label="Info" tabs={{ value: "info", onChange: () => {}, items: [info] }} />;
  return <ExportAndInfo detail={detail} info={info} />;
}

/** Folded, the title line keeps the main export button. */
function ExportAndInfo({ detail, info }: { detail: SessionDetail; info: PanelTab<BottomTab> }) {
  const tab = useUi((s) => s.bottomTab);
  const { exportFolded: folded, exportHeight: height } = useFit();
  const hasSelection = useView((s) => s.inS !== null);
  const form = useExportForm(detail);
  return (
    <Panel
      label="Export and Info"
      height={height}
      actions={folded && <MainExportButton form={form} inTitle />}
      fold={{ folded, onToggle: toggleExportFold }}
      tabs={{
        value: tab,
        onChange: openPanel,
        items: [
          {
            value: "export",
            label: "Export",
            dot: hasSelection ? "selection set" : undefined,
            keep: true,
            content: <ExportTab detail={detail} form={form} />,
          },
          info,
        ],
      }}
    />
  );
}
