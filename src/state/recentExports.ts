import { create } from "zustand";
import type { RecentEntry_Serialize as RecentEntry } from "../bindings";

/** The Clip ledger's recent exports, as last read, and why a newer read failed. `loadRecentExports` (state/jobs.ts) reads them. */
export const useRecentExports = create<{ recent: readonly RecentEntry[]; error: string | null }>(() => ({ recent: [], error: null }));
