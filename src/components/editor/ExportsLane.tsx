import { useEffect, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { CloudUpload, ExternalLink, FolderOpen, Link, X } from "lucide-react";
import { MIN_MARK_PX, pickMark, type LaneMark } from "../../lib/exportMarks";
import { formatBytes, formatRelativeDate } from "../../lib/format";
import { copyLink, fileName, requestUpload, useExports } from "../../state/exports";
import { defaultTitle, isConfigured, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { onThemeChange } from "../../state/ui";
import { useView } from "../../state/view";
import { Button } from "../ui/Button";

const HEIGHT = 22;

/** The clips exported from the recording on the timeline's time axis; overlapping ones show through each other. */
export function ExportsLane({ marks, sessionId, gameName }: { marks: readonly LaneMark[]; sessionId: string; gameName: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  /** The mark whose popover is open and where it sat (px in the lane) when it was clicked. */
  const [open, setOpen] = useState<{ key: string; x: number; w: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas || width === 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, HEIGHT);
      const color = getComputedStyle(canvas).getPropertyValue("--export-mark").trim() || "#999";
      const { viewStartS, viewEndS } = useView.getState();
      const span = viewEndS - viewStartS;
      if (span <= 0) return;
      const toX = (t: number) => ((t - viewStartS) / span) * width;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      for (const m of marks) {
        const x0 = toX(m.startS);
        const x1 = Math.max(toX(m.endS), x0 + MIN_MARK_PX);
        if (x1 < 0 || x0 > width) continue;
        if (m.kind === "pending") {
          // Pending: an outline, a faint fill and a stronger fill up to the progress.
          ctx.globalAlpha = 0.15;
          ctx.fillRect(x0, 3, x1 - x0, HEIGHT - 6);
          ctx.globalAlpha = 0.45;
          ctx.fillRect(x0, 3, (x1 - x0) * m.fraction, HEIGHT - 6);
          ctx.globalAlpha = 0.9;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(x0 + 0.75, 3.75, x1 - x0 - 1.5, HEIGHT - 7.5);
          ctx.setLineDash([]);
          continue;
        }
        // Each fill is translucent, so a stretch exported twice is drawn darker.
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x0, 3, x1 - x0, HEIGHT - 6);
        ctx.globalAlpha = 0.9;
        ctx.strokeRect(x0 + 0.75, 3.75, x1 - x0 - 1.5, HEIGHT - 7.5);
        if (m.shared) {
          // The shared indicator: a small solid dot inside the mark's start.
          ctx.beginPath();
          ctx.arc(x0 + 7, HEIGHT / 2, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    draw();
    let frame = 0;
    const redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };
    const unsubscribe = useView.subscribe(redraw);
    const unsubscribeTheme = onThemeChange(redraw);
    return () => {
      unsubscribe();
      unsubscribeTheme();
      cancelAnimationFrame(frame);
    };
  }, [marks, width]);

  // The popover is anchored at view pixels: panning or zooming moves the mark away, so it closes.
  useEffect(() => {
    if (!open) return;
    const start = useView.getState();
    return useView.subscribe((s) => {
      if (s.viewStartS !== start.viewStartS || s.viewEndS !== start.viewEndS) setOpen(null);
    });
  }, [open]);

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const { viewStartS, viewEndS } = useView.getState();
    const span = viewEndS - viewStartS;
    if (width === 0 || span <= 0) return;
    const pxS = span / width;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left - 1;
    const mark = pickMark(marks, viewStartS + x * pxS, pxS);
    if (!mark) return;
    if (mark.kind === "finished") useView.getState().setSelection(mark.startS, mark.endS);
    const x0 = ((mark.startS - viewStartS) / span) * width;
    setOpen({ key: markKey(mark), x: x0, w: Math.max(((mark.endS - mark.startS) / span) * width, MIN_MARK_PX) });
  };

  // Read the mark again from the current list: the reload after an upload replaces the clip.
  const current = open ? (marks.find((m) => markKey(m) === open.key) ?? null) : null;

  return (
    <Popover.Root open={!!current} onOpenChange={(o) => !o && setOpen(null)}>
      <div
        ref={wrapRef}
        className="loudness-lane exports-lane"
        title="Clips you exported from this recording. Click one to select it."
        onPointerUp={onPointerUp}
      >
        <canvas ref={canvasRef} style={{ width: "100%", height: HEIGHT }} />
        {open && (
          <Popover.Anchor style={{ position: "absolute", top: 0, left: open.x, width: open.w, height: HEIGHT, pointerEvents: "none" }} />
        )}
      </div>
      {current && (
        <Popover.Portal>
          <Popover.Content
            className="popover mark-popover"
            side="top"
            sideOffset={6}
            collisionPadding={8}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <MarkDetails mark={current} sessionId={sessionId} gameName={gameName} />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

/** Identifies a mark across reloads of the list; a pending mark by its job id. */
function markKey(m: LaneMark): string {
  return m.kind === "pending" ? `pending:${m.jobId}` : `finished:${m.clip.path}`;
}

/** The popover's content, one case per kind of mark. */
function MarkDetails({ mark, sessionId, gameName }: { mark: LaneMark; sessionId: string; gameName: string }) {
  const configured = useFireshare((s) => isConfigured(s.config));
  switch (mark.kind) {
    case "pending":
      return (
        <div className="mark-details">
          <div className="mark-title truncate">{mark.name ?? "Export"}</div>
          <div className="muted">
            {mark.mode === "fast" ? "Fast" : "Precise"} · {mark.fraction > 0 ? `${Math.round(mark.fraction * 100)}%` : "Queued"}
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
            {clip.mode === "fast" ? "Fast" : "Precise"} · {formatBytes(clip.sizeBytes)} · {formatRelativeDate(clip.finishedAt)}
          </div>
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
                  onClick={() => requestUpload(clip.path, gameName, clip.name ?? defaultTitle(gameName, new Date(clip.finishedAt)), sessionId)}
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
