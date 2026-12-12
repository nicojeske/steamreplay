import { create } from "zustand";
import { commands, type Listing, type Record as Highlight } from "../bindings";
import { errorMessage, unwrap } from "../lib/ipc";
import { adjacent, inTimeOrder, nextPending } from "../lib/suggestions";
import { toast } from "./toasts";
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

/** One decision at a time: a key pressed again while one runs would act on the old list. */
let deciding = false;

/** Reads `recording`'s file again if it is still the open one. */
async function refresh(recording: string) {
  if (useHighlights.getState().id === recording) await useHighlights.getState().load(recording);
}

/**
 * Ignores the selected pending suggestion, then selects and plays the next pending one (none
 * left: stays put) and offers Undo. False when nothing pending is selected, so the key does nothing.
 */
export function ignoreSelected(): boolean {
  const { id: recording, selectedId } = useHighlights.getState();
  const r = currentRecords().find((x) => x.id === selectedId && x.status === "suggested");
  if (!recording || !r) return false;
  if (deciding) return true;
  deciding = true;
  void (async () => {
    try {
      await unwrap(commands.ignoreHighlight(recording, r.id));
    } catch (e) {
      // Gone or changed on disk (or unreadable): say so and show what is there now.
      toast.error(e);
      return;
    } finally {
      await refresh(recording);
      deciding = false;
    }
    toast.success(`Ignored “${r.title}”`, [{ label: "Undo", run: () => void restoreIgnored(recording, r) }]);
    if (useHighlights.getState().id !== recording) return;
    const next = nextPending(currentRecords(), r);
    if (next) selectHighlight(next);
  })();
  return true;
}

/** Undo of an ignore: `r` is pending again, and selected if its recording is still open. */
async function restoreIgnored(recording: string, r: Highlight) {
  try {
    await unwrap(commands.restoreHighlight(recording, r.id));
  } catch (e) {
    toast.error(e);
    return;
  } finally {
    await refresh(recording);
  }
  if (useHighlights.getState().id === recording) selectHighlight(r);
}

/** True while `r` is the suggestion the dev selected and nobody moved the handles since. */
export function useIsSelected(r: Highlight): boolean {
  const selectedId = useHighlights((s) => s.selectedId);
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  return selectedId === r.id && inS === r.startS && outS === r.endS;
}
