import { create } from "zustand";
import { commands, type Listing, type Record as Highlight } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { adjacent, inTimeOrder } from "../lib/suggestions";
import { reveal, useView } from "./view";

/** What the Highlights tab shows of the open recording. `loading` is only the first read of a recording. */
export type HighlightsState =
  | { kind: "loading" }
  | { kind: "ready"; listing: Listing }
  | { kind: "error"; message: string };

type Store = {
  /** The recording the state belongs to. */
  id: string | null;
  state: HighlightsState;
  /** The suggestion the dev last selected. It still counts as selected only while in/out match its range. */
  selectedId: string | null;
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  load: async (id) => {
    if (get().id !== id) set({ id, state: { kind: "loading" }, selectedId: null });
    let state: HighlightsState;
    try {
      state = { kind: "ready", listing: await unwrap(commands.getHighlights(id)) };
    } catch (e) {
      state = { kind: "error", message: errorMessage(e) };
    }
    // The recording may have changed while reading.
    if (get().id === id) set({ state });
  },
}));

/** The records of the open recording's listing; empty while it is not read. */
export function currentRecords(): readonly Highlight[] {
  const { state } = useHighlights.getState();
  return state.kind === "ready" ? state.listing.records : [];
}

/** Makes the suggestion the in/out selection, seeks to its start and plays. */
export function selectHighlight(r: Highlight) {
  const view = useView.getState();
  useHighlights.setState({ selectedId: r.id });
  view.setSelection(r.startS, r.endS);
  view.seek(r.startS);
  reveal(r.startS);
  view.requestPlay();
}

/** Selects the next (`1`) or previous (`-1`) suggestion in time order. */
export function stepHighlight(dir: 1 | -1) {
  const next = adjacent(inTimeOrder(currentRecords()), useHighlights.getState().selectedId, dir);
  if (next) selectHighlight(next);
}

/** True while `r` is the suggestion the dev selected and nobody moved the handles since. */
export function useIsSelected(r: Highlight): boolean {
  const selectedId = useHighlights((s) => s.selectedId);
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  return selectedId === r.id && inS === r.startS && outS === r.endS;
}
