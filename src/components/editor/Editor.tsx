import { useState } from "react";
import { VideoOff } from "lucide-react";
import type { PreviewInfo, SessionDetail } from "../../bindings";
import { useReportAnalysis } from "../../state/analysis";
import { useLoadExportedClips } from "../../state/exportedClips";
import { useLoadHighlights } from "../../state/highlights";
import { LIMITS, useUi } from "../../state/ui";
import { Panel } from "../frame/Panel";
import { RightColumn } from "../frame/RightColumn";
import { RightRail } from "../frame/RightRail";
import { EmptyState } from "../ui/misc";
import { Splitter } from "../ui/Splitter";
import { Player } from "./Player";
import { TimelinePanel } from "./TimelinePanel";
import { useAnalysis } from "./useAnalysis";

/**
 * All that belongs to the open recording: the player above the timeline, the right column and its rail.
 * Keyed by session id in `App`; `useView` was reset for it before it mounts.
 */
export function Editor({ detail }: { detail: SessionDetail }) {
  const hasMedia = detail.summary.durationS > 0;
  const analysis = useAnalysis(detail);
  useReportAnalysis(hasMedia ? analysis : null);
  useLoadHighlights(detail.summary.id);
  useLoadExportedClips(detail.summary.id);
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
  const timelineHeight = useUi((s) => s.timelineHeight);

  return (
    <>
      <div className="column column-middle">
        <Panel label="Player" className="player-panel">
          {hasMedia ? (
            <Player id={detail.summary.id} onInfo={setPreview} />
          ) : (
            <EmptyState icon={<VideoOff size={28} />} title="This recording is empty">
              <p className="muted">Steam has no video chunks for it on disk (any more). Info shows what is left.</p>
            </EmptyState>
          )}
        </Panel>
        {hasMedia && (
          <>
            <Splitter
              axis="y"
              invert
              label="Resize the timeline"
              value={timelineHeight}
              min={LIMITS.timelineHeight[0]}
              max={Math.min(LIMITS.timelineHeight[1], Math.round(window.innerHeight * 0.55))}
              onChange={(v) => useUi.getState().set({ timelineHeight: v })}
            />
            <Panel label="Timeline" height={timelineHeight}>
              <TimelinePanel detail={detail} analysis={analysis} />
            </Panel>
          </>
        )}
      </div>
      <RightColumn detail={detail} analysis={hasMedia ? analysis : null} preview={preview} />
      <RightRail hasMedia={hasMedia} />
    </>
  );
}
