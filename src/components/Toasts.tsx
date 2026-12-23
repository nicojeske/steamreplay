import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { TOAST_MS, toast, useToasts, type Toast } from "../state/toasts";
import { useVideoArea } from "../state/videoArea";

/** Between the stack and the edges of the video. */
const GAP = 8;

const ICONS = { error: CircleAlert, success: CircleCheck, info: Info };

function ToastItem({ t }: { t: Toast }) {
  const timer = useRef(0);
  const start = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => toast.dismiss(t.id), TOAST_MS[t.kind]);
  };
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => {
    timer.current = window.setTimeout(() => toast.dismiss(t.id), TOAST_MS[t.kind]);
    return () => window.clearTimeout(timer.current);
  }, [t.id, t.kind, t.text]);

  const Icon = ICONS[t.kind];
  return (
    <div className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"} onMouseEnter={stop} onMouseLeave={start}>
      <Icon size={18} className="toast-icon" aria-hidden />
      <div className="toast-body">
        <div className="toast-text">{t.text}</div>
        {(t.actions?.length || t.kind === "error") && (
          <div className="toast-actions">
            {t.actions?.map((a) => (
              <button
                key={a.label}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  a.run();
                  toast.dismiss(t.id);
                }}
              >
                {a.label}
              </button>
            ))}
            {t.kind === "error" && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void writeText(t.text).catch(() => {})}>
                Copy
              </button>
            )}
          </div>
        )}
      </div>
      <button type="button" className="btn btn-icon btn-ghost btn-sm toast-close" aria-label="Dismiss" onClick={() => toast.dismiss(t.id)}>
        <X size={14} />
      </button>
    </div>
  );
}

/** Every `Modal` portals its overlay straight into the body. */
function watchModals(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
}
const modalOpen = () => document.querySelector(".modal-overlay") !== null;

/**
 * Puts the stack over the video's bottom right corner. Without a video, or under a dialog (which the
 * video's corner would put it across), the style sheet's place in the window's corner stays.
 */
function useOverVideo(): CSSProperties | undefined {
  const video = useVideoArea((s) => s.el);
  const underModal = useSyncExternalStore(watchModals, modalOpen);
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!video) return;
    const measure = () => {
      const r = video.getBoundingClientRect();
      setPlace({
        right: window.innerWidth - r.right + GAP,
        bottom: window.innerHeight - r.bottom + GAP,
        width: Math.min(380, r.width - 2 * GAP),
      });
    };
    // Also fires once right away. The video's area changes size with the splitters and the window.
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [video]);
  return video && !underModal ? place : undefined;
}

/** The toast stack, below any persistent `children` such as the update prompt. */
export function Toasts({ children }: { children?: ReactNode }) {
  const toasts = useToasts((s) => s.toasts);
  const style = useOverVideo();
  return (
    <div className="toasts" aria-live="polite" style={style}>
      {children}
      {toasts.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}
