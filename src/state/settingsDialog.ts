import { create } from "zustand";

type SettingsDialog = { open: boolean; set: (open: boolean) => void };

/** Whether the settings are open. What ends while they are closed says so in a toast. */
export const useSettingsDialog = create<SettingsDialog>((set) => ({ open: false, set: (open) => set({ open }) }));
