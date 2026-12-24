import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { withDetails } from "../lib/failure";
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
      <Icon size={16} className="toast-icon" aria-hidden />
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
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void writeText(withDetails(t.text, t.details)).catch(() => {})}>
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

/** Between the stack and the window's right edge, and the narrowest it can be and still be read. */
const EDGE = 8;
const MIN_BESIDE_MODAL = 240;

/**
 * Puts the stack over the video's bottom right corner; without a video, the style sheet's place in
 * the window's corner, above the status bar, stays. So it does under a dialog, in the space right of
 * the dialog, so that it covers no button of it; a dialog that leaves too little moves over and narrows
 * while there are toasts.
 */
function usePlace(filled: boolean, underModal: boolean): CSSProperties | undefined {
  const video = useVideoArea((s) => s.el);
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      root.classList.remove("toasts-beside-modal");
      if (underModal) {
        // The dialog's own width, without what an earlier call did to it or its opening animation.
        const modal = document.querySelector<HTMLElement>(".modal");
        const room = modal ? (window.innerWidth - modal.offsetWidth) / 2 : 0;
        const width = Math.min(380, Math.max(room - 2 * EDGE, MIN_BESIDE_MODAL));
        if (filled && room < width + 2 * EDGE) {
          root.style.setProperty("--toast-room", `${width + 2 * EDGE}px`);
          root.classList.add("toasts-beside-modal");
        }
        setPlace({ width });
      } else if (video) {
        const r = video.getBoundingClientRect();
        const bottom = window.innerHeight - r.bottom + GAP;
        setPlace({
          right: window.innerWidth - r.right + GAP,
          bottom,
          width: Math.min(380, r.width - 2 * GAP),
          maxHeight: `calc(100vh - var(--topbar-h) - ${bottom + GAP}px)`,
        });
      } else setPlace(undefined);
    };
    measure();
    // The video's area changes size with the splitters and the window.
    const observer = new ResizeObserver(measure);
    if (video) observer.observe(video);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.classList.remove("toasts-beside-modal");
    };
  }, [video, underModal, filled]);
  return place;
}

/** The toast stack, below any persistent `children` such as the update prompt. */
export function Toasts({ children }: { children?: ReactNode }) {
  const toasts = useToasts((s) => s.toasts);
  const underModal = useSyncExternalStore(watchModals, modalOpen);
  const style = usePlace(toasts.length > 0 || !!children, underModal);
  const stack = useRef<HTMLDivElement>(null);
  // The newest is at the bottom and stays in view when the stack is too tall for the window.
  const newest = toasts[toasts.length - 1]?.id;
  useLayoutEffect(() => {
    if (stack.current) stack.current.scrollTop = stack.current.scrollHeight;
  }, [newest, style]);
  return (
    // Under a dialog, a click here leaves the focus in the dialog, where its keys work.
    <div className="toasts" aria-live="polite" ref={stack} style={style} onMouseDown={underModal ? (e) => e.preventDefault() : undefined}>
      {children}
      {toasts.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}
