import { create } from "zustand";

/** Whether the `?` keyboard shortcuts overlay is open; the `?` key, the top bar and the clip editor's lane toolbar open it. */
export const useShortcutsOverlay = create<{ open: boolean; set: (open: boolean) => void }>((set) => ({ open: false, set: (open) => set({ open }) }));

export const openShortcuts = () => useShortcutsOverlay.getState().set(true);
