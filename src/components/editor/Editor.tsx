import { useEffect, useRef, useState } from "react";
import { Info, VideoOff } from "lucide-react";
import type { PreviewInfo, SessionDetail } from "../../bindings";
import { TRACKS_NOTE } from "../../lib/nightcap";
import { useReportAnalysis } from "../../state/analysis";
import { useLoadExportedClips } from "../../state/exportedClips";
import { useLoadHighlights } from "../../state/highlights";
import { RecordingFrame } from "../frame/RecordingFrame";
import { ExportPanel } from "../inspector/ExportPanel";
import { HighlightsPanel } from "../inspector/HighlightsPanel";
import { EmptyState } from "../ui/misc";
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
  const playingOn = useRef(false);
  // With all footage deleted there is no next player, and footage that comes back later doesn't start by itself.
  useEffect(() => {
    if (!hasMedia) playingOn.current = false;
  }, [hasMedia]);

  return (
    <RecordingFrame
      hasMedia={hasMedia}
      player={
        hasMedia ? (
          // Its time 0 is the first chunk, and it knows no chunk after the last: with other ones, another player.
          <>
            <Player key={`${detail.summary.id} ${detail.chunks.first} ${detail.chunks.last}`} id={detail.summary.id} onInfo={setPreview} playingOn={playingOn} />
            {detail.tracksNote && (
              <p className="tracks-note">
                <Info size={14} aria-hidden />
                {TRACKS_NOTE[detail.tracksNote]}
              </p>
            )}
          </>
        ) : (
          <EmptyState icon={<VideoOff size={28} />} title="This recording is empty">
            <p className="muted">There are no video chunks for it on disk (any more). Info shows what is left.</p>
          </EmptyState>
        )
      }
      timeline={<TimelinePanel detail={detail} analysis={analysis} />}
      top={<HighlightsPanel detail={detail} analysis={analysis} />}
      bottom={<ExportPanel detail={detail} preview={preview} hasMedia={hasMedia} />}
    />
  );
}
