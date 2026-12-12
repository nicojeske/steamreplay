import { create } from "zustand";
import { Channel } from "@tauri-apps/api/core";
import { commands, type Listing, type Progress, type Record as Highlight, type TitledRange } from "../bindings";
import { IpcError, errorMessage, unwrap } from "../lib/ipc";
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
  /** The record whose title row is open for approving. */
  approvingId: string | null;
  /** Approvals whose clip is still exporting, by `savingKey`, with the export's progress (0..1). */
  saving: Readonly<Record<string, number>>;
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  approvingId: null,
  saving: {},
  load: async (id) => {
    if (get().id !== id) set({ id, state: { kind: "loading" }, selectedId: null, approvingId: null });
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

/** Approvals outlive the open recording, so they are known by recording and record. */
export const savingKey = (recording: string, id: string) => `${recording}#${id}`;

function setSaving(key: string, fraction: number | null) {
  useHighlights.setState((s) => {
    const saving = { ...s.saving };
    if (fraction === null) delete saving[key];
    else saving[key] = fraction;
    return { saving };
  });
}

const isSaving = (recording: string, id: string) => savingKey(recording, id) in useHighlights.getState().saving;

/** The records of the open recording's listing; empty while it is not read. */
export function currentRecords(): readonly Highlight[] {
  const { state } = useHighlights.getState();
  return state.kind === "ready" ? state.listing.records : [];
}

/** Makes the suggestion the in/out selection, seeks to its start and plays. */
export function selectHighlight(r: Highlight) {
  const view = useView.getState();
  useHighlights.setState({ selectedId: r.id, approvingId: null });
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

/** After deciding `decided`, selects and plays the next pending suggestion whose clip isn't already saving (none: stays). */
function moveOn(recording: string, decided: Highlight) {
  if (useHighlights.getState().id !== recording) return;
  const next = nextPending(
    currentRecords().filter((r) => !isSaving(recording, r.id)),
    decided,
  );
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
  if (deciding || isSaving(recording, r.id)) return true;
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
    toast.success(`Ignored “${r.title}”`, [{ label: "Undo", run: () => void restore(recording, r, null) }]);
    moveOn(recording, r);
  })();
  return true;
}

/**
 * Undo of an ignore or an approve: `r` is pending again with `putBack` as its range and title
 * (`null`: the ones it has), and selected if its recording is still open.
 */
async function restore(recording: string, r: Highlight, putBack: TitledRange | null) {
  try {
    await unwrap(commands.restoreHighlight(recording, r.id, putBack));
  } catch (e) {
    toast.error(e);
    return;
  } finally {
    await refresh(recording);
  }
  if (useHighlights.getState().id === recording) selectHighlight({ ...r, ...(putBack ?? {}) });
}

/**
 * Opens the title row for approving the selected suggestion (or ignored record). False when none
 * is selected, its clip is already saving, or there is no selection to save.
 */
export function openApprove(): boolean {
  const { id: recording, selectedId } = useHighlights.getState();
  const r = currentRecords().find((x) => x.id === selectedId && x.status !== "kept");
  if (!recording || !r || isSaving(recording, r.id)) return false;
  return openApproveFor(r);
}

/** Opens the title row on `r`; the current in/out selection is the range it will save. */
export function openApproveFor(r: Highlight): boolean {
  const { inS, outS } = useView.getState();
  if (inS === null || outS === null) return false;
  useHighlights.setState({ approvingId: r.id });
  return true;
}

export function cancelApprove() {
  useHighlights.setState({ approvingId: null });
}

/**
 * Approves `r` with the current selection and `title` (blank: Claude's), then moves on at once
 * while the clip exports in the background.
 */
export function confirmApprove(r: Highlight, title: string) {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  useHighlights.setState({ approvingId: null });
  if (!recording || inS === null || outS === null) return;
  approve(recording, r, { startS: inS, endS: outS, title: title.trim() || r.title });
  moveOn(recording, r);
}

/**
 * Exports `r`'s clip for `saved` and keeps it. Undo cancels a running export, or restores the
 * record with the range and title it had. A failed export leaves it as it was, with Retry.
 */
function approve(recording: string, r: Highlight, saved: TitledRange) {
  const key = savingKey(recording, r.id);
  const jobId = crypto.randomUUID();
  const before: TitledRange = { startS: r.startS, endS: r.endS, title: r.title };
  let outcome: "running" | "kept" | "failed" = "running";
  let undone = false;

  const progress = new Channel<Progress>();
  progress.onmessage = (p) => {
    if (key in useHighlights.getState().saving) setSaving(key, p.fraction);
  };
  setSaving(key, 0);
  toast.success(`Saving “${saved.title}”…`, [
    {
      label: "Undo",
      run: () => {
        if (outcome === "kept") void restore(recording, r, before);
        else if (outcome === "running") {
          undone = true;
          void commands.cancelJob(jobId);
        }
      },
    },
  ]);

  void (async () => {
    try {
      await unwrap(commands.approveHighlight(recording, r.id, r.status, saved, jobId, progress));
      outcome = "kept";
    } catch (e) {
      outcome = "failed";
      if (!(e instanceof IpcError && e.kind === "cancelled")) {
        const failed = new Error(`Could not save the clip of “${saved.title}”: ${errorMessage(e)}`);
        toast.error(failed, [{ label: "Retry", run: () => approve(recording, r, saved) }]);
      }
    } finally {
      setSaving(key, null);
      await refresh(recording);
    }
    if (!undone) return;
    // Undo came while the export was finishing, or cancelled it.
    if (outcome === "kept") await restore(recording, r, before);
    else if (useHighlights.getState().id === recording) selectHighlight(r);
  })();
}

/** Un-approves kept highlight `r`: it is ignored again and its clip is deleted. */
export async function unapprove(r: Highlight) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  try {
    await unwrap(commands.unapproveHighlight(recording, r.id));
    toast.info(`Un-approved “${r.title}”; its clip is deleted`);
  } catch (e) {
    toast.error(e);
  } finally {
    await refresh(recording);
  }
}

/** True while `r` is the suggestion the dev selected and nobody moved the handles since. */
export function useIsSelected(r: Highlight): boolean {
  const selectedId = useHighlights((s) => s.selectedId);
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  return selectedId === r.id && inS === r.startS && outS === r.endS;
}
