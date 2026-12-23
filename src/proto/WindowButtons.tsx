// PROTOTYPE (#147), throwaway. The window's own buttons, for a window without the system's title bar.
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./window-buttons.css";

const Icon = ({ d }: { d: string }) => <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden><path d={d} /></svg>;

export function WindowButtons() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    const w = getCurrentWindow();
    const read = () => void w.isMaximized().then(setMax);
    read();
    const off = w.onResized(read);
    return () => void off.then((f) => f());
  }, []);
  const w = getCurrentWindow();
  return (
    <div className="wb">
      <button type="button" tabIndex={-1} aria-label="Minimise" onClick={() => void w.minimize()}><Icon d="M0 5.5h10" /></button>
      <button type="button" tabIndex={-1} aria-label={max ? "Restore" : "Maximise"} onClick={() => void w.toggleMaximize()}><Icon d={max ? "M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2" : "M.5.5h9v9h-9z"} /></button>
      <button type="button" tabIndex={-1} aria-label="Close" className="wb-close" onClick={() => void w.close()}><Icon d="M0 0l10 10M10 0L0 10" /></button>
    </div>
  );
}
