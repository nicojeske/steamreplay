import { useEffect, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { dragColumn, LIMITS } from "../../lib/windowFit";
import { closeFloating } from "../../state/panels";
import { loadRecordings, useRecordings } from "../../state/recordings";
import { useUi } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { JobsPanel } from "../exports/JobsPanel";
import { Library } from "../library/Library";
import { IconButton } from "../ui/Button";
import { Splitter } from "../ui/Splitter";
import { Floating } from "./Floating";
import { Panel } from "./Panel";

type Props = { onSelect: (id: string) => void };

/**
 * Library above Jobs, with the divider beside them; nothing while both are hidden. In a window without
 * room for the column, the panel asked for floats over the rest.
 */
export function LeftColumn({ onSelect }: Props) {
  const fit = useFit();
  const library = useUi((s) => s.libraryOpen);
  const jobs = useUi((s) => s.jobsOpen);
  const set = useUi((s) => s.set);

  // Back in its column, it doesn't float again in the next small window.
  useEffect(() => {
    if (fit.leftHasRoom) closeFloating();
  }, [fit.leftHasRoom]);

  if (fit.floating === "library") return <Floating name="Library">{(look) => <LibraryPanel onSelect={onSelect} {...look} />}</Floating>;
  if (fit.floating === "jobs") return <Floating name="Jobs">{(look) => <JobsPanel {...look} />}</Floating>;
  if (fit.left === 0) return null;
  return (
    <>
      <div className="column column-left" style={{ width: fit.left }}>
        {library && <LibraryPanel onSelect={onSelect} />}
        {library && jobs && (
          <Splitter
            axis="y"
            invert
            label="Resize Jobs"
            value={fit.jobsHeight}
            min={LIMITS.jobsHeight[0]}
            max={fit.jobsMax}
            onChange={(v) => set({ jobsHeight: v })}
          />
        )}
        {jobs && <JobsPanel height={library ? fit.jobsHeight : undefined} />}
      </div>
      <Splitter
        axis="x"
        label="Resize the left column"
        value={fit.left}
        min={LIMITS.leftWidth[0]}
        max={fit.leftMax}
        onChange={(width) => set(dragColumn(fit, "left", width, useUi.getState()))}
      />
    </>
  );
}

function LibraryPanel({ onSelect, actions, className }: Props & { actions?: ReactNode; className?: string }) {
  const { sessions, listError, reading, selectedId } = useRecordings();
  return (
    <Panel
      label="Library"
      title="Library"
      className={className}
      actions={
        <>
          <IconButton
            label="Refresh the recordings"
            size="sm"
            tooltipSide="bottom"
            icon={<RefreshCw size={14} className={reading ? "spin" : undefined} />}
            disabled={reading}
            onClick={() => void loadRecordings()}
          />
          {actions}
        </>
      }
    >
      <Library sessions={sessions} error={listError} onRetry={() => void loadRecordings()} selectedId={selectedId} onSelect={onSelect} />
    </Panel>
  );
}
