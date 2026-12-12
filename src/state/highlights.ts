import { useEffect } from "react";
import { create } from "zustand";
import { Channel } from "@tauri-apps/api/core";
import { commands, type Listing, type Progress, type HighlightRecord, type TitledRange } from "../bindings";
import { IpcError, errorMessage, unwrap, type Result } from "../lib/ipc";
import { adjacent, nextPending, pendingInTimeOrder } from "../lib/suggestions";
import { toast, type ToastAction } from "./toasts";
import { reveal, useView } from "./view";

/** What the Highlights tab shows of the open recording. `loading` is only the first read of a recording. */
export type HighlightsState =
  | { kind: "loading" }
  | { kind: "ready"; listing: Listing }
  | { kind: "error"; message: string };

type Saving = { recording: string; id: string; fraction: number };

type Store = {
  /** The recording the state belongs to. */
  id: string | null;
  state: HighlightsState;
  /** The suggestion the dev last selected. Cleared when a recording is opened. */
  selectedId: string | null;
  /** The record whose title row is open for approving. */
  approvingId: string | null;
  /** Approvals whose clip is still exporting, with the export's progress (0..1). They outlive the open recording. */
  saving: readonly Saving[];
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  approvingId: null,
  saving: [],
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

const sameApproval = (recording: string, id: string) => (x: Saving) => x.recording === recording && x.id === id;

/** The export progress (0..1) of the approval of record `id` of `recording`; undefined when none runs. */
export const savingFraction = (saving: readonly Saving[], recording: string, id: string) =>
  saving.find(sameApproval(recording, id))?.fraction;

/** Sets the progress of an approval (null: it is over). */
function setSaving(recording: string, id: string, fraction: number | null) {
  useHighlights.setState((s) => {
    const others = s.saving.filter((x) => !sameApproval(recording, id)(x));
    return { saving: fraction === null ? others : [...others, { recording, id, fraction }] };
  });
}

const isSaving = (recording: string, id: string) => savingFraction(useHighlights.getState().saving, recording, id) !== undefined;

/**
 * Reads the open recording's highlights when it opens and whenever the window is focused again
 * (so a gather run that finished meanwhile shows up), and starts without a selection. Mounted
 * with the editor, so the timeline lane works on any inspector tab.
 */
export function useLoadHighlights(id: string) {
  useEffect(() => {
    useHighlights.setState({ selectedId: null, approvingId: null });
    const load = () => void useHighlights.getState().load(id);
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [id]);
}

/** The records of the open recording's listing; empty while it is not read. */
export function currentRecords(): readonly HighlightRecord[] {
  const { state } = useHighlights.getState();
  return state.kind === "ready" ? state.listing.records : [];
}

/** The record the dev selected, if the open recording still has it. */
export function selectedRecord(): HighlightRecord | undefined {
  return currentRecords().find((x) => x.id === useHighlights.getState().selectedId);
}

/** Makes the suggestion the in/out selection, seeks to its start and plays. */
export function selectHighlight(r: HighlightRecord) {
  const view = useView.getState();
  useHighlights.setState({ selectedId: r.id, approvingId: null });
  view.setSelection(r.startS, r.endS);
  view.seek(r.startS);
  reveal(r.startS);
  view.requestPlay();
}

/** Selects the next (`1`) or previous (`-1`) pending suggestion in time order. */
export function stepHighlight(dir: 1 | -1) {
  const next = adjacent(pendingInTimeOrder(currentRecords()), useHighlights.getState().selectedId, dir);
  if (next) selectHighlight(next);
}

/** After deciding `decided`, selects and plays the next pending suggestion whose clip isn't already saving (none: stays). */
function moveOn(recording: string, decided: HighlightRecord) {
  if (useHighlights.getState().id !== recording) return;
  const next = nextPending(
    currentRecords().filter((r) => !isSaving(recording, r.id)),
    decided,
  );
  if (next) selectHighlight(next);
}

/** One decision at a time: a key pressed again while one runs would act on the old list. */
let decisionInFlight = false;

/** Reads `recording`'s file again if it is still the open one. */
async function refresh(recording: string) {
  if (useHighlights.getState().id === recording) await useHighlights.getState().load(recording);
}

/**
 * Runs a decision on `recording`'s file, then reads the file again whatever came of it. A failure
 * (a record gone or changed on disk, an unreadable file) is shown as `onError` says, by default
 * as an error toast. True when the decision went through.
 */
async function decide(
  recording: string,
  command: Promise<Result<unknown>>,
  onError: (e: unknown) => void = (e) => toast.error(e),
): Promise<boolean> {
  try {
    await unwrap(command);
    return true;
  } catch (e) {
    onError(e);
    return false;
  } finally {
    await refresh(recording);
  }
}

/**
 * Ignores the selected pending suggestion, then selects and plays the next pending one (none
 * left: stays put) and offers Undo. False when nothing pending is selected, so the key does nothing.
 */
export function ignoreSelected(): boolean {
  const { id: recording } = useHighlights.getState();
  const r = selectedRecord();
  if (!recording || r?.status !== "suggested") return false;
  if (decisionInFlight || isSaving(recording, r.id)) return true;
  decisionInFlight = true;
  void (async () => {
    const ignored = await decide(recording, commands.ignoreHighlight(recording, r.id));
    decisionInFlight = false;
    if (!ignored) return;
    toast.success(`Ignored “${r.title}”`, [{ label: "Undo", run: () => void restore(recording, r, null) }]);
    moveOn(recording, r);
  })();
  return true;
}

/**
 * Undo of an ignore or an approve: `r` is pending again with `putBack` as its range and title
 * (`null`: the ones it has), and selected if its recording is still open.
 */
async function restore(recording: string, r: HighlightRecord, putBack: TitledRange | null) {
  if (!(await decide(recording, commands.restoreHighlight(recording, r.id, putBack)))) return;
  if (useHighlights.getState().id === recording) selectHighlight({ ...r, ...(putBack ?? {}) });
}

/**
 * Opens the title row for approving `r` (a suggestion or an ignored record); the current in/out
 * selection is the range it will save. False when `r` is missing or kept, its clip is already
 * saving, or there is no selection to save.
 */
export function openApproveFor(r: HighlightRecord | undefined): boolean {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  if (!recording || !r || r.status === "kept" || isSaving(recording, r.id) || inS === null || outS === null) return false;
  useHighlights.setState({ approvingId: r.id });
  return true;
}

export function cancelApprove() {
  useHighlights.setState({ approvingId: null });
}

/**
 * Approves `r` with the current selection and `title` (blank: Claude's), then moves on at once
 * while the clip exports in the background. `people` are the picked Fireshare tag names; `null`
 * when the picker had none to offer (Fireshare not connected, or its tags did not load): no
 * people, and the remembered ones stay as they were.
 */
export function confirmApprove(r: HighlightRecord, title: string, people: string[] | null) {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  useHighlights.setState({ approvingId: null });
  if (!recording || inS === null || outS === null) return;
  approve(recording, r, { startS: inS, endS: outS, title: title.trim() || r.title }, people ?? []);
  if (people) {
    unwrap(commands.setFireshareLastPeople(people)).catch((e: unknown) => console.warn("could not remember the people", e));
  }
  moveOn(recording, r);
}

/**
 * Exports `r`'s clip for `saved` and keeps it. Undo cancels a running export, or restores the
 * record with the range and title it had. A failed export leaves it as it was, with Retry.
 */
function approve(recording: string, r: HighlightRecord, saved: TitledRange, people: string[]) {
  const jobId = crypto.randomUUID();
  const before: TitledRange = { startS: r.startS, endS: r.endS, title: r.title };
  let outcome: "running" | "kept" | "failed" = "running";
  let undone = false;

  const progress = new Channel<Progress>();
  progress.onmessage = (p) => {
    if (isSaving(recording, r.id)) setSaving(recording, r.id, p.fraction);
  };
  setSaving(recording, r.id, 0);
  const undo: ToastAction[] = [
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
  ];
  const toastId = toast.success(`Saving “${saved.title}”…`, undo);

  void (async () => {
    const kept = await decide(recording, commands.approveHighlight(recording, r.id, r.status, saved, people, jobId, progress), (e) => {
      toast.dismiss(toastId);
      if (e instanceof IpcError && e.kind === "cancelled") return;
      const failed = new Error(`Could not save the clip of “${saved.title}”: ${errorMessage(e)}`);
      toast.error(failed, [{ label: "Retry", run: () => approve(recording, r, saved, people) }]);
    });
    outcome = kept ? "kept" : "failed";
    setSaving(recording, r.id, null);
    // Still offers Undo, which now restores the record.
    if (kept && !undone) toast.replaceSuccess(toastId, `Approved “${saved.title}”`, undo);
    if (!undone) return;
    // Undo came while the export was finishing, or cancelled it.
    if (kept) await restore(recording, r, before);
    else if (useHighlights.getState().id === recording) selectHighlight(r);
  })();
}

/** Un-approves kept highlight `r`: it is ignored again and its clip is deleted. */
export async function unapprove(r: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  if (await decide(recording, commands.unapproveHighlight(recording, r.id))) {
    toast.info(`Un-approved “${r.title}”; its clip is deleted`);
  }
}

/** True while `r` is the suggestion the dev selected. */
export function useIsSelected(r: HighlightRecord): boolean {
  return useHighlights((s) => s.selectedId === r.id);
}
