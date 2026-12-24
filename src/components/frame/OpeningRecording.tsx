import { openPanel, toggleExportFold } from "../../state/panels";
import { useUi, type BottomTab, type TopTab } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { Loading } from "../ui/states";
import { Panel, type PanelTab } from "./Panel";
import { RecordingFrame } from "./RecordingFrame";

const tab = <T extends string>(value: T, label: string): PanelTab<T> => ({ value, label, content: <Loading /> });

/** The panels of a recording that is being read, in the places they will have. */
export function OpeningRecording({ hasMedia }: { hasMedia: boolean }) {
  return (
    <RecordingFrame
      hasMedia={hasMedia}
      player={
        <div className="player">
          <div className={hasMedia ? "video-frame" : "opening-empty"}>
            <Loading />
          </div>
          {hasMedia && <div className="transport" />}
        </div>
      }
      timeline={<Loading />}
      top={<Top />}
      bottom={hasMedia ? <Bottom /> : <Panel label="Info" tabs={{ value: "info", onChange: () => {}, items: [tab("info", "Info")] }} />}
    />
  );
}

/** Which tab it opens on isn't known yet, so none is active. */
function Top() {
  return (
    <Panel<TopTab | "none">
      label="Highlights and Moments"
      tabs={{ value: "none", onChange: () => {}, items: [tab("highlights", "Highlights"), tab("moments", "Moments")] }}
    >
      <Loading />
    </Panel>
  );
}

function Bottom() {
  const value = useUi((s) => s.bottomTab);
  const { exportFolded: folded, exportHeight: height } = useFit();
  return (
    <Panel<BottomTab>
      label="Export and Info"
      height={height}
      fold={{ folded, onToggle: toggleExportFold }}
      tabs={{ value, onChange: openPanel, items: [tab("export", "Export"), tab("info", "Info")] }}
    />
  );
}
