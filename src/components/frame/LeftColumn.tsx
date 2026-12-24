import { RefreshCw } from "lucide-react";
import { loadRecordings, useRecordings } from "../../state/recordings";
import { LIMITS, useUi } from "../../state/ui";
import { JobsPanel } from "../exports/JobsPanel";
import { Library } from "../library/Library";
import { IconButton } from "../ui/Button";
import { Splitter } from "../ui/Splitter";
import { Panel } from "./Panel";

/** Library above Jobs, with the divider beside them; nothing while both are hidden. */
export function LeftColumn({ onSelect }: { onSelect: (id: string) => void }) {
  const { sessions, listError, reading, selectedId } = useRecordings();
  const library = useUi((s) => s.libraryOpen);
  const jobs = useUi((s) => s.jobsOpen);
  const width = useUi((s) => s.leftWidth);
  const jobsHeight = useUi((s) => s.jobsHeight);
  const set = useUi((s) => s.set);
  if (!library && !jobs) return null;
  return (
    <>
      <div className="column column-left" style={{ width }}>
        {library && (
          <Panel
            label="Library"
            title="Library"
            actions={
              <IconButton
                label="Refresh the recordings"
                size="sm"
                tooltipSide="bottom"
                icon={<RefreshCw size={14} className={reading ? "spin" : undefined} />}
                disabled={reading}
                onClick={() => void loadRecordings()}
              />
            }
          >
            <Library sessions={sessions} error={listError} onRetry={() => void loadRecordings()} selectedId={selectedId} onSelect={onSelect} />
          </Panel>
        )}
        {library && jobs && (
          <Splitter
            axis="y"
            invert
            label="Resize Jobs"
            value={jobsHeight}
            min={LIMITS.jobsHeight[0]}
            max={Math.min(LIMITS.jobsHeight[1], Math.round(window.innerHeight * 0.6))}
            onChange={(v) => set({ jobsHeight: v })}
          />
        )}
        {jobs && <JobsPanel height={library ? jobsHeight : undefined} />}
      </div>
      <Splitter
        axis="x"
        label="Resize the left column"
        value={width}
        min={LIMITS.leftWidth[0]}
        max={LIMITS.leftWidth[1]}
        onChange={(leftWidth) => set({ leftWidth })}
      />
    </>
  );
}
