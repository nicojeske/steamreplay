import { useEffect } from "react";
import { create } from "zustand";
import { Channel } from "@tauri-apps/api/core";
import {
  commands,
  type Game,
  type HighlightRecord,
  type Listing,
  type Progress,
  type TitledRange,
  type UploadMeta,
} from "../bindings";
import { IpcError, errorMessage, unwrap, type Result } from "../lib/ipc";
import { adjacent, nextPending, pendingInTimeOrder } from "../lib/suggestions";
import { isConfigured, useFireshare } from "./fireshare";
import { toast, type ToastAction } from "./toasts";
import { reveal, useView } from "./view";

/** What the Highlights tab shows of the open recording. `loading` is only the first read of a recording. */
export type HighlightsState =
  | { kind: "loading" }
  | { kind: "ready"; listing: Listing }
  | { kind: "error"; message: string };

/** An approval still under way: its clip exporting (`saving`) or uploading to Fireshare (`uploading`), with progress (0..1). */
export type InFlight = { recording: string; id: string; phase: "saving" | "uploading"; fraction: number };

type Store = {
  /** The recording the state belongs to. */
  id: string | null;
  state: HighlightsState;
  /** The suggestion the dev last selected. Cleared when a recording is opened. */
  selectedId: string | null;
  /** The record whose title row is open for approving. */
  approvingId: string | null;
  /** Approvals whose clip is still exporting or uploading. They outlive the open recording. */
  inFlight: readonly InFlight[];
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  approvingId: null,
  inFlight: [],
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

const sameApproval = (recording: string, id: string) => (x: InFlight) => x.recording === recording && x.id === id;

/** The approval of record `id` of `recording` that is under way; undefined when none is. */
export const inFlightOf = (inFlight: readonly InFlight[], recording: string, id: string) =>
  inFlight.find(sameApproval(recording, id));

/** Sets the phase and progress of an approval (`null`: it is over). */
function setInFlight(recording: string, id: string, phase: InFlight["phase"] | null, fraction = 0) {
  useHighlights.setState((s) => {
    const others = s.inFlight.filter((x) => !sameApproval(recording, id)(x));
    return { inFlight: phase === null ? others : [...others, { recording, id, phase, fraction }] };
  });
}

const phaseOf = (recording: string, id: string) => inFlightOf(useHighlights.getState().inFlight, recording, id)?.phase;
const isInFlight = (recording: string, id: string) => phaseOf(recording, id) !== undefined;

/** A progress channel that updates the approval while it is in `phase`. */
function progressOf(recording: string, id: string, phase: InFlight["phase"]): Channel<Progress> {
  const progress = new Channel<Progress>();
  progress.onmessage = (p) => {
    if (phaseOf(recording, id) === phase) setInFlight(recording, id, phase, p.fraction);
  };
  return progress;
}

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

/** After deciding `decided`, selects and plays the next pending suggestion that isn't already being approved (none: stays). */
function moveOn(recording: string, decided: HighlightRecord) {
  if (useHighlights.getState().id !== recording) return;
  const next = nextPending(
    currentRecords().filter((r) => !isInFlight(recording, r.id)),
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
 * as an error toast. The record as written when the decision went through, else null.
 */
async function decide(
  recording: string,
  command: Promise<Result<HighlightRecord>>,
  onError: (e: unknown) => void = (e) => toast.error(e),
): Promise<HighlightRecord | null> {
  try {
    return await unwrap(command);
  } catch (e) {
    onError(e);
    return null;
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
  if (decisionInFlight || isInFlight(recording, r.id)) return true;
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
 * still saving or uploading, or there is no selection to save.
 */
export function openApproveFor(r: HighlightRecord | undefined): boolean {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  if (!recording || !r || r.status === "kept" || isInFlight(recording, r.id) || inS === null || outS === null) return false;
  useHighlights.setState({ approvingId: r.id });
  return true;
}

export function cancelApprove() {
  useHighlights.setState({ approvingId: null });
}

/** What the approve picker settled for Fireshare. */
export type FireshareChoice = {
  /** The recording's Steam game, whose remembered Fireshare game the upload uses. */
  gameName: string;
  /** The picked tag names; `null` when the tags did not load: no people, and the remembered ones stay. */
  people: string[] | null;
  /** The Fireshare game picked in the game step (`null`: no game); left out when the step was not shown. */
  game?: number | null;
};

/** Steam games for which "no game" was picked this session; the setting can't hold it, so the picker asks again after a restart. */
const noGameChosen = new Set<string>();

/** True when the picker should ask for the Fireshare game of `gameName`: none remembered that the server still has. */
export function needsGame(gameName: string, remembered: number | null, games: readonly Game[]): boolean {
  if (games.length === 0 || noGameChosen.has(gameName)) return false;
  return !games.some((g) => g.id === remembered);
}

/**
 * Approves `r` with the current selection and `title` (blank: Claude's), then moves on at once
 * while the clip exports and, with Fireshare connected (`fireshare` not null), uploads in the
 * background. The picked people and game are remembered for the next approval.
 */
export function confirmApprove(r: HighlightRecord, title: string, fireshare: FireshareChoice | null) {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  useHighlights.setState({ approvingId: null });
  if (!recording || inS === null || outS === null) return;
  const people = fireshare?.people ?? null;
  approve(recording, r, { startS: inS, endS: outS, title: title.trim() || r.title }, people ?? [], fireshare);
  if (people) {
    unwrap(commands.setFireshareLastPeople(people)).catch((e: unknown) => console.warn("could not remember the people", e));
  }
  if (fireshare?.game !== undefined) {
    const { gameName, game } = fireshare;
    if (game === null) noGameChosen.add(gameName);
    unwrap(commands.setFireshareGame(gameName, game)).catch((e: unknown) => console.warn("could not remember the Fireshare game", e));
  }
  moveOn(recording, r);
}

/**
 * Exports `r`'s clip for `saved` and keeps it, then uploads it when `fireshare` is given and
 * Fireshare is still connected. Undo cancels a running export, or restores the record with the
 * range and title it had. A failed export leaves it as it was, with Retry, and uploads nothing.
 */
function approve(recording: string, r: HighlightRecord, saved: TitledRange, people: string[], fireshare: FireshareChoice | null) {
  const jobId = crypto.randomUUID();
  const before: TitledRange = { startS: r.startS, endS: r.endS, title: r.title };
  let outcome: "running" | "kept" | "failed" = "running";
  let undone = false;

  setInFlight(recording, r.id, "saving");
  const progress = progressOf(recording, r.id, "saving");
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
      toast.error(failed, [{ label: "Retry", run: () => approve(recording, r, saved, people, fireshare) }]);
    });
    outcome = kept ? "kept" : "failed";
    // Straight from "saving…" to "uploading…", so the row never shows a bare kept in between.
    if (kept?.clip && fireshare && !undone && isConfigured(useFireshare.getState().config)) {
      void upload(recording, kept.id, kept.clip, saved.title, people, fireshare);
    } else setInFlight(recording, r.id, null);
    // Still offers Undo, which now restores the record.
    if (kept && !undone) toast.replaceSuccess(toastId, `Approved “${saved.title}”`, undo);
    if (!undone) return;
    // Undo came while the export was finishing, or cancelled it.
    if (kept) await restore(recording, r, before);
    else if (useHighlights.getState().id === recording) selectHighlight(r);
  })();
}

/**
 * Uploads kept highlight `id`'s `clip` to Fireshare as its own cancellable job and records the
 * link on it (also when the server already had the clip). A failure leaves the record kept
 * without a link and is logged.
 */
async function upload(recording: string, id: string, clip: string, title: string, people: string[], fireshare: FireshareChoice) {
  const jobId = crypto.randomUUID();
  setInFlight(recording, id, "uploading");
  const progress = progressOf(recording, id, "uploading");
  try {
    const meta = await uploadMeta(title, people, fireshare);
    const result = await unwrap(commands.fireshareUpload(clip, meta, jobId, progress));
    await unwrap(commands.recordHighlightUpload(recording, id, result.url));
  } catch (e) {
    console.warn(`could not upload highlight ${id} of ${recording} to Fireshare`, e);
    if (!(e instanceof IpcError && e.kind === "cancelled")) {
      toast.error(new Error(`Could not upload “${title}” to Fireshare: ${errorMessage(e)}`));
    }
  } finally {
    setInFlight(recording, id, null);
    await refresh(recording);
  }
}

/**
 * Title, game, folder and tags of a highlight's upload: the game picked in the picker, else the
 * one remembered for the Steam game (if the server still has it), with that game's folder rule;
 * the people as the server's current tag ids. A person the server no longer has is skipped.
 */
async function uploadMeta(title: string, people: string[], fireshare: FireshareChoice): Promise<UploadMeta> {
  const options = await useFireshare.getState().loadOptions();
  const remembered =
    fireshare.game !== undefined ? fireshare.game : await unwrap(commands.getFireshareGame(fireshare.gameName)).catch(() => null);
  const gameId = options.games.some((g) => g.id === remembered) ? remembered : null;
  const folder = gameId === null ? null : (options.folderRules.find((r) => r.gameId === gameId)?.folder ?? null);
  const tagIds = people.flatMap((name) => {
    const tag = options.tags.find((t) => t.name === name);
    if (!tag) console.warn(`not tagging ${name}: the Fireshare server has no such tag any more`);
    return tag ? [tag.id] : [];
  });
  return { title, gameId, tagIds, folder };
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
