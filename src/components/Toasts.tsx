import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { TOAST_MS, toast, useToasts, type Toast } from "../state/toasts";
import { useVideoArea } from "../state/videoArea";
import { usePlaces } from "../proto/dialogs/state";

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

/** Between the stack and the window's edge, and the narrowest it can be and still be read. */
const EDGE = 8;
const MIN_BESIDE_MODAL = 240;

/**
 * Puts the stack over the video's bottom right corner; without a video, the style sheet's place in
 * the window's corner stays. Under a dialog it takes the space right of the dialog, so that it covers
 * no button of it; a dialog that leaves too little moves over and narrows while there are toasts.
 */
function usePlace(filled: boolean): CSSProperties | undefined {
  const video = useVideoArea((s) => s.el);
  const underModal = useSyncExternalStore(watchModals, modalOpen);
  const where = usePlaces((s) => s.toasts);
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      root.classList.remove("toasts-beside-modal");
      // PROTOTYPE (#150)
      if (where === "top") return setPlace({ left: "50%", right: "auto", bottom: "auto", top: 40, transform: "translateX(-50%)", width: 400, maxHeight: window.innerHeight - 80 });
      if (where === "status") {
        const free = document.querySelector(".pl-status > .spacer")?.getBoundingClientRect();
        const left = (free?.left ?? 200) + 12;
        return setPlace({ left, right: "auto", bottom: 0, width: Math.min(760, Math.max(260, (free?.right ?? 800) - left - 12)) });
      }
      if (underModal) {
        // The dialog's own width, without what an earlier call did to it or its opening animation.
        const modal = document.querySelector<HTMLElement>(".modal");
        const room = modal ? (window.innerWidth - modal.offsetWidth) / 2 : 0;
        const width = Math.min(380, Math.max(room - 2 * EDGE, MIN_BESIDE_MODAL));
        if (filled && room < width + 2 * EDGE) {
          root.style.setProperty("--toast-room", `${width + 2 * EDGE}px`);
          root.classList.add("toasts-beside-modal");
        }
        setPlace({ right: EDGE, bottom: EDGE, width, maxHeight: window.innerHeight - 2 * EDGE });
      } else if (video) {
        const r = video.getBoundingClientRect();
        const bottom = window.innerHeight - r.bottom + GAP;
        setPlace({
          right: window.innerWidth - r.right + GAP,
          bottom,
          width: Math.min(380, r.width - 2 * GAP),
          maxHeight: window.innerHeight - bottom - GAP,
        });
      } else setPlace({ right: 8, bottom: 31 });
    };
    measure();
    // The video's area changes size with the splitters and the window.
    const observer = new ResizeObserver(measure);
    if (video) observer.observe(video);
    const free = document.querySelector(".pl-status > .spacer");
    if (free) observer.observe(free);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.classList.remove("toasts-beside-modal");
    };
  }, [video, underModal, filled, where]);
  return place;
}

/** The toast stack, below any persistent `children` such as the update prompt. */
export function Toasts({ children }: { children?: ReactNode }) {
  const toasts = useToasts((s) => s.toasts);
  const style = usePlace(toasts.length > 0 || !!children);
  const stack = useRef<HTMLDivElement>(null);
  // The newest is at the bottom and stays in view when the stack is too tall for the window.
  const newest = toasts[toasts.length - 1]?.id;
  useLayoutEffect(() => {
    if (stack.current) stack.current.scrollTop = stack.current.scrollHeight;
  }, [newest, style]);
  // PROTOTYPE (#150): the status bar has room for one; the others wait behind it.
  const line = usePlaces((s) => s.toasts === "status");
  const shown = line ? toasts.slice(-1) : toasts;
  const hidden = toasts.length - shown.length + (line && children && toasts.length > 0 ? 1 : 0);
  return (
    <div className={`toasts ${line ? "is-line" : ""}`} aria-live="polite" ref={stack} style={style}>
      {(!line || toasts.length === 0) && children}
      {hidden > 0 && <span className="toast-more" hidden>+{hidden}</span>}
      {shown.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}
