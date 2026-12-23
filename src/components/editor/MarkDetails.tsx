import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { CloudUpload, ExternalLink, FolderOpen, Link, X } from "lucide-react";
import { joinedLength } from "../../lib/cuts";
import type { LaneMark } from "../../lib/exportMarks";
import { presetLabel } from "../../lib/exportPresets";
import { formatBytes, formatRelativeDate } from "../../lib/format";
import { copyLink, fileName, requestUpload, useExports } from "../../state/exports";
import { defaultTitle, isConfigured, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { ReviewChip } from "../fireshare/ReviewChip";
import { Button } from "../ui/Button";

/** The popover's content, one case per kind of mark. */
export function MarkDetails({ mark, sessionId, gameName }: { mark: LaneMark; sessionId: string; gameName: string }) {
  const configured = useFireshare((s) => isConfigured(s.config));
  switch (mark.kind) {
    case "pending":
      return (
        <div className="mark-details">
          <div className="mark-title truncate">{mark.name ?? "Export"}</div>
          <div className="muted">
            {joinedLength(mark.segments).toFixed(1)} s · {presetLabel(mark.preset)} · {mark.fraction > 0 ? `${Math.round(mark.fraction * 100)}%` : "Queued"}
          </div>
          <div className="mark-actions">
            <Button size="sm" icon={<X size={14} />} onClick={() => useExports.getState().cancel(mark.jobId)}>
              Cancel
            </Button>
          </div>
        </div>
      );
    case "finished": {
      const { clip } = mark;
      const url = clip.fireshareUrl ?? null;
      return (
        <div className="mark-details">
          <div className="mark-title truncate">{clip.name ?? fileName(clip.path)}</div>
          <div className="muted">
            {joinedLength(mark.segments).toFixed(1)} s · {clip.preset && `${presetLabel(clip.preset)} · `}
            {formatBytes(clip.sizeBytes)} · {formatRelativeDate(clip.finishedAt)}
          </div>
          {url && (
            <div>
              <ReviewChip url={url} />
            </div>
          )}
          <div className="mark-actions">
            <Button size="sm" icon={<FolderOpen size={14} />} onClick={() => void revealItemInDir(clip.path).catch(toast.error)}>
              Show in folder
            </Button>
            {url ? (
              <>
                <Button size="sm" icon={<Link size={14} />} onClick={() => void copyLink(url)}>
                  Copy link
                </Button>
                <Button size="sm" icon={<ExternalLink size={14} />} onClick={() => void openUrl(url).catch(toast.error)}>
                  Open
                </Button>
              </>
            ) : (
              configured && (
                <Button
                  size="sm"
                  icon={<CloudUpload size={14} />}
                  onClick={() =>
                    requestUpload(clip.path, gameName, clip.name ?? defaultTitle(gameName, new Date(clip.finishedAt)), {
                      recording: sessionId,
                      segments: clip.segments,
                    })
                  }
                >
                  Upload to Fireshare
                </Button>
              )
            )}
          </div>
        </div>
      );
    }
  }
}
