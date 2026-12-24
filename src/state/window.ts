import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** The window as the system has it now. */
export type WindowState = {
  focused: boolean;
  maximized: boolean;
  /**
   * The system draws its own title bar. `decorations` in `src-tauri/tauri.conf.json` decides it, and
   * is the one place to go back to that: the app's window buttons then hide by themselves.
   */
  decorated: boolean;
};

/** Follows the window, also when the system changes it and not the app's own buttons. */
export function useWindowState(): WindowState {
  const [state, setState] = useState<WindowState>({ focused: true, maximized: false, decorated: false });
  useEffect(() => {
    const w = getCurrentWindow();
    let gone = false;
    const set = (part: Partial<WindowState>) => !gone && setState((s) => ({ ...s, ...part }));
    const readMaximized = () => void w.isMaximized().then((maximized) => set({ maximized }));
    const unlisten = [w.onResized(readMaximized), w.onFocusChanged((e) => set({ focused: e.payload }))];
    readMaximized();
    void w.isFocused().then((focused) => set({ focused }));
    void w.isDecorated().then((decorated) => set({ decorated }));
    return () => {
      gone = true;
      for (const stop of unlisten) void stop.then((f) => f());
    };
  }, []);
  return state;
}
