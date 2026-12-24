import { RefreshCw } from "lucide-react";
import type { SessionSummary } from "../../bindings";
import { LIMITS, useUi } from "../../state/ui";
import { Library } from "../library/Library";
import { IconButton } from "../ui/Button";
import { Splitter } from "../ui/Splitter";
import { Panel } from "./Panel";

type Props = {
  /** `null` while the first list loads. */
  sessions: SessionSummary[] | null;
  selectedId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onRefresh: () => void;
};

/** The left column with the divider beside it; nothing while its panels are hidden. */
export function LeftColumn({ sessions, selectedId, loading, onSelect, onRefresh }: Props) {
  const library = useUi((s) => s.libraryOpen);
  const width = useUi((s) => s.leftWidth);
  if (!library) return null;
  return (
    <>
      <div className="column column-left" style={{ width }}>
        <Panel
          label="Library"
          title="Library"
          actions={
            <IconButton
              label="Refresh the recordings"
              size="sm"
              tooltipSide="bottom"
              icon={<RefreshCw size={14} className={loading ? "spin" : undefined} />}
              disabled={loading}
              onClick={onRefresh}
            />
          }
        >
          <Library sessions={sessions} selectedId={selectedId} onSelect={onSelect} />
        </Panel>
      </div>
      <Splitter
        axis="x"
        label="Resize the left column"
        value={width}
        min={LIMITS.leftWidth[0]}
        max={LIMITS.leftWidth[1]}
        onChange={(leftWidth) => useUi.getState().set({ leftWidth })}
      />
    </>
  );
}
