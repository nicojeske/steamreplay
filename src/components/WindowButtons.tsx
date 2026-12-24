import { getCurrentWindow } from "@tauri-apps/api/window";

const MINIMISE = "M0 5.5h10";
const MAXIMISE = "M.5.5h9v9h-9z";
const RESTORE = "M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2";
const CLOSE = "M0 0l10 10M10 0L0 10";

/** Minimise, maximise or restore, and close, for a window without the system's title bar. */
export function WindowButtons({ maximized }: { maximized: boolean }) {
  const w = getCurrentWindow();
  return (
    <div className="window-buttons">
      <WindowButton label="Minimise" icon={MINIMISE} onClick={() => void w.minimize()} />
      <WindowButton label={maximized ? "Restore" : "Maximise"} icon={maximized ? RESTORE : MAXIMISE} onClick={() => void w.toggleMaximize()} />
      {/* Asks to close, so that an unsaved edit is still asked about (see `LeaveQuestion`). */}
      <WindowButton label="Close the window" icon={CLOSE} className="window-close" onClick={() => void w.close()} />
    </div>
  );
}

type ButtonProps = { label: string; icon: string; className?: string; onClick: () => void };

/** Like a system's title bar button, it never takes the focus: Space keeps playing the video. */
function WindowButton({ label, icon, className, onClick }: ButtonProps) {
  return (
    <button type="button" tabIndex={-1} aria-label={label} className={className} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden>
        <path d={icon} />
      </svg>
    </button>
  );
}
