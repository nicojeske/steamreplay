import { useEffect } from "react";
import { create } from "zustand";
import {
  commands,
  type Game,
  type Gag,
  type HighlightRecord,
  type HighlightUpload,
  type Listing,
  type Segment,
  type TitledSegments,
} from "../bindings";
import { errorMessage, unwrap, type Result } from "../lib/ipc";
import { jobError, runJob, type JobEnd, type JobRunning } from "../lib/jobs";
import { adjacent, nextPending, outerBounds, pendingInTimeOrder, trimSegments } from "../lib/suggestions";
import { isConfigured, useFireshare } from "./fireshare";
import { refreshReviewStates } from "./reviewStates";
import { toast, type ToastAction } from "./toasts";
import { reveal, useView, type Gap } from "./view";

/** What the Highlights tab shows of the open recording. `loading` is only the first read of a recording. */
export type HighlightsState =
  | { kind: "loading" }
  | { kind: "ready"; listing: Listing }
  | { kind: "error"; message: string };

/**
 * A publish job of a record still under way: its clip exporting (`saving`) or uploading to Fireshare
 * (`uploading`), with progress (0..1). `jobId` is the job whose events it shows; `undone` once the dev
 * pressed Undo, which then puts things right.
 */
export type InFlight = {
  recording: string;
  id: string;
  jobId: string;
  phase: "saving" | "uploading";
  fraction: number;
  undone?: boolean;
};

/**
 * The selected record's segments as the dev reviews them (with the segments trimmed so far), and
 * the one that owns the in/out selection; `null`: the whole record, its outer range.
 */
export type SegmentDraft = { id: string; segments: readonly Segment[]; active: number | null };

/**
 * A gag video job still under way for running gag `gagId`: its clips being joined (`making`) or
 * its video uploading to Fireshare (`uploading`), with progress (0..1).
 */
export type GagJob = {
  recording: string;
  gagId: string;
  jobId: string;
  phase: "making" | "uploading";
  fraction: number;
};

type Store = {
  /** The recording the state belongs to. */
  id: string | null;
  state: HighlightsState;
  /** The suggestion the dev last selected. Cleared when a recording is opened. */
  selectedId: string | null;
  /** The selected record's segments under review; null with nothing selected. */
  draft: SegmentDraft | null;
  /** The running gag the dev last clicked on its header; null when they selected a record instead. */
  selectedGagId: string | null;
  /** The record whose title row is open for approving. */
  approvingId: string | null;
  /** Approvals whose clip is still exporting or uploading. They outlive the open recording. */
  inFlight: readonly InFlight[];
  /** Gag video jobs still running. They outlive the open recording. */
  gagJobs: readonly GagJob[];
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  draft: null,
  selectedGagId: null,
  approvingId: null,
  inFlight: [],
  gagJobs: [],
  load: async (id) => {
    if (get().id !== id)
      set({
        id,
        state: { kind: "loading" },
        selectedId: null,
        draft: null,
        selectedGagId: null,
        approvingId: null,
      });
    let state: HighlightsState;
    try {
      state = {
        kind: "ready",
        listing: await unwrap(commands.getHighlights(id)),
      };
    } catch (e) {
      state = { kind: "error", message: errorMessage(e) };
    }
    // The recording may have changed while reading.
    if (get().id === id) set({ state });
  },
}));

const sameApproval = (recording: string, id: string) => (x: InFlight) =>
  x.recording === recording && x.id === id;

/** The approval of record `id` of `recording` that is under way; undefined when none is. */
export const inFlightOf = (
  inFlight: readonly InFlight[],
  recording: string,
  id: string,
) => inFlight.find(sameApproval(recording, id));

/** Shows `job` as the publish job of its record, in place of an earlier one. */
function startInFlight(job: InFlight) {
  useHighlights.setState((s) => ({
    inFlight: [...s.inFlight.filter((x) => !sameApproval(job.recording, job.id)(x)), job],
  }));
}

/** The record's publish job, if it is job `jobId`. */
const jobOf = (jobId: string) =>
  useHighlights.getState().inFlight.find((x) => x.jobId === jobId);

/** Changes job `jobId`'s entry; one that is over (or replaced) stays as it is. */
function updateJob(jobId: string, change: Partial<InFlight>) {
  useHighlights.setState((s) => ({
    inFlight: s.inFlight.map((x) => (x.jobId === jobId ? { ...x, ...change } : x)),
  }));
}

/** Removes job `jobId`'s entry and returns it as it was last. */
function endJob(jobId: string): InFlight | undefined {
  const entry = jobOf(jobId);
  useHighlights.setState((s) => ({
    inFlight: s.inFlight.filter((x) => x.jobId !== jobId),
  }));
  return entry;
}

/** The in-flight phase of a job phase: the clip exports (`saving`), or uploads (`uploading`). */
const inFlightPhase = (phase: JobRunning["phase"]): InFlight["phase"] =>
  phase === "export" ? "saving" : "uploading";

/** Shows a `running` event of job `jobId` on its row. */
const showRunning = (jobId: string) => (e: JobRunning) =>
  updateJob(jobId, {
    phase: inFlightPhase(e.phase),
    fraction: e.fraction,
  });

const isInFlight = (recording: string, id: string) =>
  inFlightOf(useHighlights.getState().inFlight, recording, id) !== undefined;

/**
 * Reads the open recording's highlights when it opens and whenever the window is focused again
 * (so a gather run that finished meanwhile shows up), and starts without a selection. Mounted
 * with the editor, so the timeline lane works on any inspector tab.
 */
export function useLoadHighlights(id: string) {
  useEffect(() => {
    useHighlights.setState({ selectedId: null, selectedGagId: null, draft: null, approvingId: null });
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

/** True when `r` is a member of a running gag of the open recording. */
function isGagMember(r: HighlightRecord): boolean {
  const { state } = useHighlights.getState();
  return state.kind === "ready" && state.listing.gags.some((g) => g.members.includes(r.id));
}

/** The record the dev selected, if the open recording still has it. */
export function selectedRecord(): HighlightRecord | undefined {
  return currentRecords().find(
    (x) => x.id === useHighlights.getState().selectedId,
  );
}

/** The draft of `r` while it is selected. */
function selectedDraft(r: HighlightRecord): SegmentDraft | null {
  const { selectedId, draft } = useHighlights.getState();
  return selectedId === r.id && draft?.id === r.id ? draft : null;
}

/** `r`'s segments under review: the draft while `r` is selected, else its own, as a whole. */
const draftOf = (r: HighlightRecord): SegmentDraft =>
  selectedDraft(r) ?? { id: r.id, segments: r.segments, active: null };

/**
 * The segments approving `r` would save now: its segments under review with the in/out selection
 * applied to the segment it owns (see `trimSegments`). Null when the selection is outside that
 * segment, so approving is refused.
 */
export function savedSegments(r: HighlightRecord): Segment[] | null {
  const { segments, active } = draftOf(r);
  const { inS, outS } = useView.getState();
  return trimSegments(segments, active, inS, outS);
}

/**
 * The segments to show of `r`: while it is selected, those approving would save (or, with the
 * selection outside, the ones under review); else its own.
 */
export function shownSegments(r: HighlightRecord): readonly Segment[] {
  const draft = selectedDraft(r);
  return draft ? (savedSegments(r) ?? draft.segments) : r.segments;
}

/**
 * True while the selected suggestion (or ignored record) owns the in/out selection, that is the
 * selection still overlaps it: approving cuts exactly that range, so the timeline shows no
 * Fast-export snap.
 */
export function suggestionOwnsSelection(): boolean {
  const r = selectedRecord();
  return r !== undefined && r.status !== "kept" && savedSegments(r) !== null;
}

/** The gaps between `segments`, which playback of them skips. */
const gapsBetween = (segments: readonly Segment[]): Gap[] =>
  segments.slice(1).map((s, i) => ({ fromS: segments[i].endS, toS: s.startS }));

/** Makes the suggestion the in/out selection, seeks to its start and plays. */
export function selectHighlight(r: HighlightRecord) {
  const view = useView.getState();
  useHighlights.setState({
    selectedId: r.id,
    selectedGagId: null,
    draft: { id: r.id, segments: r.segments, active: null },
    approvingId: null,
  });
  const { startS, endS } = outerBounds(r);
  view.setSelection(startS, endS);
  view.seek(startS);
  view.setSkips(gapsBetween(r.segments));
  reveal(startS);
  view.requestPlay();
}

/**
 * Makes segment `i` of `r` (as shown) the in/out selection, keeping the segments trimmed so far,
 * so changing in/out changes that segment; seeks to its start and plays. Selects `r` if it isn't.
 */
export function selectSegment(r: HighlightRecord, i: number) {
  const segments = shownSegments(r);
  const segment = segments[i];
  if (!segment) return;
  useHighlights.setState({ selectedId: r.id, selectedGagId: null, draft: { id: r.id, segments, active: i }, approvingId: null });
  const view = useView.getState();
  view.setSelection(segment.startS, segment.endS);
  view.seek(segment.startS);
  reveal(segment.startS);
  view.requestPlay();
}

/**
 * Makes `segments` the ones under review of `r` (selecting it), as a whole: in/out is their outer
 * range. Playback that was skipping gaps skips the new ones.
 */
function reviewWhole(r: HighlightRecord, segments: readonly Segment[]) {
  useHighlights.setState({ selectedId: r.id, selectedGagId: null, draft: { id: r.id, segments, active: null }, approvingId: null });
  const view = useView.getState();
  view.setSelection(segments[0].startS, segments[segments.length - 1].endS);
  if (view.skips.length > 0) view.setSkips(gapsBetween(segments));
}

/** Drops segment `i` of `r` (as shown), keeping the others as trimmed so far; the last one left stays. */
export function dropSegment(r: HighlightRecord, i: number) {
  const segments = shownSegments(r);
  if (segments.length < 2 || !segments[i]) return;
  reviewWhole(r, segments.filter((_, j) => j !== i));
}

/** Merges the segments of `r` (as shown) into one continuous range, from the first start to the last end. */
export function mergeSegments(r: HighlightRecord) {
  const segments = shownSegments(r);
  reviewWhole(r, [{ startS: segments[0].startS, endS: segments[segments.length - 1].endS }]);
}

/** Selects the next (`1`) or previous (`-1`) pending suggestion in time order. */
export function stepHighlight(dir: 1 | -1) {
  const next = adjacent(
    pendingInTimeOrder(currentRecords()),
    useHighlights.getState().selectedId,
    dir,
  );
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
  if (useHighlights.getState().id === recording)
    await useHighlights.getState().load(recording);
}

/**
 * Runs a decision on `recording`'s file, then reads the file again whatever came of it. A failure
 * (a record gone or changed on disk, an unreadable file) is shown as `onError` says, by default
 * as an error toast. The record as written when the decision went through, else null.
 */
async function decide<T>(
  recording: string,
  command: Promise<Result<T>>,
  onError: (e: unknown) => void = (e) => toast.error(e),
): Promise<T | null> {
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
    const ignored = await decide(
      recording,
      commands.ignoreHighlight(recording, r.id),
    );
    decisionInFlight = false;
    if (!ignored) return;
    toast.success(`Ignored “${r.title}”`, [
      { label: "Undo", run: () => void restore(recording, r, null) },
    ]);
    moveOn(recording, r);
  })();
  return true;
}

/**
 * Undo of an ignore or an approve: `r` is pending again with `putBack` as its range and title
 * (`null`: the ones it has), and selected if its recording is still open.
 */
async function restore(
  recording: string,
  r: HighlightRecord,
  putBack: TitledSegments | null,
): Promise<HighlightRecord | null> {
  const restored = await decide(
    recording,
    commands.restoreHighlight(recording, r.id, putBack),
  );
  if (restored && useHighlights.getState().id === recording)
    selectHighlight({ ...r, ...(putBack ?? {}) });
  return restored;
}

/**
 * Undo of an approve: Rust cancels its job if it still runs (an export, or an upload), waits for it
 * to end, and puts `r` back among the suggestions with `before` if the approve kept it; an upload the
 * server already finished keeps its link. Selects `r` again and says so when the video is on
 * Fireshare anyway.
 */
async function undoApprove(
  recording: string,
  r: HighlightRecord,
  before: TitledSegments,
  title: string,
) {
  useHighlights.setState((s) => ({
    inFlight: s.inFlight.map((x) =>
      sameApproval(recording, r.id)(x) ? { ...x, undone: true } : x,
    ),
  }));
  const restored = await decide(
    recording,
    commands.undoHighlightApprove(recording, r.id, before),
  );
  if (useHighlights.getState().id === recording)
    selectHighlight(restored ? { ...r, ...before } : r);
  if (restored?.fireshareUrl)
    toast.info(`Undone; “${title}” is still on Fireshare`);
}

/**
 * Opens the title row for approving `r` (a suggestion or an ignored record); the current in/out
 * selection sets the segment it owns (see `savedSegments`). False when `r` is missing or kept,
 * its clip is already still saving or uploading, or there is no selection to save. A selection
 * outside that segment is refused with a hint and left as it is (true: the key was handled).
 */
export function openApproveFor(r: HighlightRecord | undefined): boolean {
  const { id: recording } = useHighlights.getState();
  const { inS, outS } = useView.getState();
  if (
    !recording ||
    !r ||
    r.status === "kept" ||
    isInFlight(recording, r.id) ||
    inS === null ||
    outS === null
  )
    return false;
  if (!savedSegments(r)) {
    toast.info("Selection is outside this suggestion");
    return true;
  }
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

/**
 * What the per-game memory holds for "no game was picked". The upload dialog reads the same
 * setting and, as with any game the server doesn't have, falls back to guessing by name.
 */
const NO_GAME = 0;

/** True when the picker should ask for the Fireshare game of a Steam game: none remembered that the server still has, and "no game" not picked before. */
export function needsGame(
  remembered: number | null,
  games: readonly Game[],
): boolean {
  if (games.length === 0 || remembered === NO_GAME) return false;
  return !games.some((g) => g.id === remembered);
}

/**
 * Approves `r` with the segments the current selection makes of it (see `savedSegments`) and
 * `title` (blank: Claude's), then moves on at once
 * while the clip exports and, with Fireshare connected (`fireshare` not null), uploads in the
 * background. A running gag's member is not uploaded: its gag video is what goes to Fireshare, and
 * its row still offers Upload. The picked people and game are remembered for the next approval.
 */
export function confirmApprove(
  r: HighlightRecord,
  title: string,
  fireshare: FireshareChoice | null,
) {
  const { id: recording } = useHighlights.getState();
  const segments = savedSegments(r);
  useHighlights.setState({ approvingId: null });
  if (!recording || !segments) return;
  const people = fireshare?.people ?? null;
  // People `null` (the tags did not load): the record keeps the people it has.
  approve(
    recording,
    r,
    { segments, title: title.trim() || r.title },
    people ?? r.people ?? [],
    fireshare && !isGagMember(r)
      ? {
          steamGame: fireshare.gameName,
          game: fireshare.game === undefined ? null : (fireshare.game ?? NO_GAME),
        }
      : null,
  );
  if (people) {
    unwrap(commands.setFireshareLastPeople(people)).catch((e: unknown) =>
      console.warn("could not remember the people", e),
    );
  }
  if (fireshare?.game !== undefined) {
    const { gameName, game } = fireshare;
    unwrap(commands.setFireshareGame(gameName, game ?? NO_GAME)).catch(
      (e: unknown) => console.warn("could not remember the Fireshare game", e),
    );
  }
  moveOn(recording, r);
}

/**
 * Approves `r` with `saved` and `people` as one publish job: exports the clip and keeps the record,
 * then uploads it when `upload` is given and Fireshare is connected. Undo cancels the job, or restores
 * the record with the range and title it had. A failed export leaves it as it was, with Retry; a
 * failed upload leaves it kept without a link, with Retry of the upload.
 */
function approve(
  recording: string,
  r: HighlightRecord,
  saved: TitledSegments,
  people: string[],
  upload: HighlightUpload | null,
) {
  const jobId = crypto.randomUUID();
  const before: TitledSegments = { segments: r.segments, title: r.title };
  const undo: ToastAction[] = [
    {
      label: "Undo",
      run: () => void undoApprove(recording, r, before, saved.title),
    },
  ];
  startInFlight({ recording, id: r.id, jobId, phase: "saving", fraction: 0 });
  const toastId = toast.success(`Saving “${saved.title}”…`, undo);
  // Still offers Undo, which now restores the record.
  const approved = () =>
    toast.replaceSuccess(toastId, `Approved “${saved.title}”`, undo);
  const show = showRunning(jobId);

  void runJob(
    (events) =>
      commands.publishHighlight(
        recording,
        r.id,
        { expected: r.status, saved, people },
        upload,
        jobId,
        events,
      ),
    "export",
    (e) => {
      const entry = jobOf(jobId);
      // Straight from "saving…" to "uploading…": the record is kept now.
      if (inFlightPhase(e.phase) === "uploading" && entry?.phase === "saving") {
        if (!entry.undone) approved();
        void refresh(recording);
      }
      show(e);
    },
  ).then(async (end) => {
    const entry = endJob(jobId);
    await refresh(recording);
    // Undo puts things right; a cancelled job was cancelled by it.
    if (entry?.undone || end.kind === "cancelled") return;
    const kept = end.kind === "done" || end.phase === "upload";
    if (kept && entry?.phase === "saving") approved();
    if (end.kind === "done") {
      if (end.upload) void refreshReviewStates();
    } else if (end.phase === "export") {
      toast.dismiss(toastId);
      toast.error(
        new Error(
          `Could not save the clip of “${saved.title}”: ${errorMessage(jobError(end))}`,
        ),
        [
          {
            label: "Retry",
            run: () => retryApprove(recording, r.id, saved, people, upload),
          },
        ],
      );
    } else if (upload) uploadFailed(recording, r.id, saved.title, upload.steamGame, end);
  });
}

/**
 * Retry of an approve that failed to save: acts on the record as it is now, and only if it is still
 * the pending record the approve started from (not approved, undone or in flight again meanwhile).
 */
function retryApprove(
  recording: string,
  id: string,
  saved: TitledSegments,
  people: string[],
  upload: HighlightUpload | null,
) {
  if (useHighlights.getState().id !== recording || isInFlight(recording, id)) return;
  const now = currentRecords().find((x) => x.id === id);
  if (!now || now.status === "kept") return;
  approve(recording, now, saved, people, upload);
}

/** Shows why the upload of record `id` failed, with Retry of the upload. */
function uploadFailed(
  recording: string,
  id: string,
  title: string,
  gameName: string,
  end: Extract<JobEnd, { kind: "failed" }>,
) {
  toast.error(
    new Error(
      `Could not upload “${title}” to Fireshare: ${errorMessage(jobError(end))}`,
    ),
    [{ label: "Retry", run: () => upload(recording, id, title, gameName) }],
  );
}

/**
 * Uploads record `id` of `recording` as a publish job from the upload step, with the Fireshare game
 * remembered for `gameName`. Rust reads the record as it is now: one that was undone or un-approved
 * meanwhile is not uploaded, and a re-approved title and people are the current ones. A failure
 * leaves the record kept without a link ("not on Fireshare"), with Retry. Nothing happens while the
 * record is already saving or uploading.
 */
function upload(recording: string, id: string, title: string, gameName: string) {
  if (isInFlight(recording, id)) return;
  const jobId = crypto.randomUUID();
  startInFlight({ recording, id, jobId, phase: "uploading", fraction: 0 });
  void runJob(
    (events) =>
      commands.publishHighlight(
        recording,
        id,
        null,
        { steamGame: gameName, game: null },
        jobId,
        events,
      ),
    "upload",
    showRunning(jobId),
  ).then(async (end) => {
    endJob(jobId);
    await refresh(recording);
    if (end.kind === "failed") uploadFailed(recording, id, title, gameName, end);
    else if (end.kind === "done") {
      if (end.upload) void refreshReviewStates();
      else if (end.record?.status !== "kept")
        toast.info("Not uploading: the highlight is no longer kept");
    }
  });
}

/**
 * Uploads kept highlight `r` of the open recording from its row: with its title and people and
 * the Fireshare game remembered for `gameName`, with no picker (of `recording`, the open one by
 * default). Does nothing when Fireshare isn't connected, `r` has no clip or is already saving or uploading.
 */
export function uploadKept(
  r: HighlightRecord,
  gameName: string,
  recording = useHighlights.getState().id,
) {
  if (!recording || r.status !== "kept" || !r.clip) return;
  if (!isConfigured(useFireshare.getState().config)) return;
  upload(recording, r.id, r.title, gameName);
}

/** Un-approves kept highlight `r`: it is ignored again and its clip is deleted; a video on Fireshare stays there. */
export async function unapprove(r: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  const ignored = await decide(
    recording,
    commands.unapproveHighlight(recording, r.id),
  );
  if (!ignored) return;
  toast.info(
    ignored.fireshareUrl
      ? `Un-approved “${r.title}”; its clip is deleted, but the video is still on Fireshare`
      : `Un-approved “${r.title}”; its clip is deleted`,
  );
}

/** What a row shows of Fireshare; `null`: nothing (Fireshare not connected, or a record never uploaded). */
export type FireshareRowState =
  | { kind: "open"; url: string }
  | { kind: "notOnFireshare" }
  | { kind: "stillOnFireshare"; url: string };

/**
 * A row's Fireshare state, from the record alone: kept with a link is on Fireshare; kept without
 * one is not (also an upload cut off by closing the app); pending or ignored with a link is still
 * on Fireshare after an Undo or un-approve.
 */
export function fireshareRowState(
  r: HighlightRecord,
  connected: boolean,
): FireshareRowState | null {
  if (!connected) return null;
  if (r.status === "kept")
    return r.fireshareUrl
      ? { kind: "open", url: r.fireshareUrl }
      : { kind: "notOnFireshare" };
  return r.fireshareUrl
    ? { kind: "stillOnFireshare", url: r.fireshareUrl }
    : null;
}

/** True while `r` is the suggestion the dev selected. */
export function useIsSelected(r: HighlightRecord): boolean {
  return useHighlights((s) => s.selectedId === r.id);
}

/** The segments to show of `r` (see `shownSegments`), kept current while it is selected and trimmed. */
export function useShownSegments(r: HighlightRecord): readonly Segment[] {
  const selected = useHighlights((s) => s.selectedId === r.id);
  useHighlights((s) => (selected ? s.draft : null));
  useView((s) => (selected ? s.inS : null));
  useView((s) => (selected ? s.outS : null));
  return shownSegments(r);
}

/** The index of `r`'s segment that owns the in/out selection; null while none does (or `r` isn't selected). */
export function useActiveSegment(r: HighlightRecord): number | null {
  return useHighlights((s) => (s.selectedId === r.id && s.draft?.id === r.id ? s.draft.active : null));
}

// ---- Running gags ----

/** Selects running gag `gag`: its members are marked on the timeline lane. The selected record stays. */
export function selectGag(gag: Gag) {
  useHighlights.setState({ selectedGagId: gag.id });
}

/**
 * Renames `gag` of the open recording to `title` (trimmed; a blank one changes nothing), then
 * reads the file again.
 */
export async function renameGag(gag: Gag, title: string) {
  const { id: recording } = useHighlights.getState();
  const trimmed = title.trim();
  if (!recording || !trimmed || trimmed === gag.title) return;
  await decide(recording, commands.renameGag(recording, gag.id, trimmed));
}

/** Takes `record` out of `gag`; the record itself stays as it is. */
export async function takeOutOfGag(gag: Gag, record: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (recording) await decide(recording, commands.removeGagMember(recording, gag.id, record.id));
}

/** Adds `record`, which is in no running gag, to `gag`. */
export async function addToGag(gag: Gag, record: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (recording) await decide(recording, commands.addGagMember(recording, gag.id, record.id));
}

/**
 * Ignores the members of `gag` that are still pending, and offers Undo, which makes them pending
 * again. If the selected suggestion was one of them, goes on to the next pending one.
 */
export async function ignoreRestOfGag(gag: Gag) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  const ignored = await decide(recording, commands.ignoreRestOfGag(recording, gag.id));
  if (!ignored) return;
  if (ignored.length === 0) {
    toast.info(`Nothing pending left in “${gag.title}”`);
    return;
  }
  toast.success(`Ignored ${ignored.length} of “${gag.title}”`, [
    {
      label: "Undo",
      run: () =>
        void (async () => {
          for (const r of ignored) await decide(recording, commands.restoreHighlight(recording, r.id, null));
        })(),
    },
  ]);
  const selected = selectedRecord();
  if (selected && ignored.some((r) => r.id === selected.id)) moveOn(recording, selected);
}

/** Deletes `gag`, only the grouping: its members stay as they are. Undo puts it back as it was. */
export async function deleteGag(gag: Gag) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  let failed = false;
  await decide(recording, commands.deleteGag(recording, gag.id), (e) => {
    failed = true;
    toast.error(e);
  });
  if (failed) return;
  if (useHighlights.getState().selectedGagId === gag.id) useHighlights.setState({ selectedGagId: null });
  toast.success(`Deleted running gag “${gag.title}”`, [
    { label: "Undo", run: () => void decide(recording, commands.restoreGag(recording, gag)) },
  ]);
}

// ---- Gag videos ----

/** The gag video job of gag `gagId` of `recording` that is running; undefined when none is. */
export const gagJobOf = (jobs: readonly GagJob[], recording: string, gagId: string) =>
  jobs.find((j) => j.recording === recording && j.gagId === gagId);

/**
 * Runs the gag video job of `gag` of `recording`: with `make`, joins its kept members' clips
 * into the video; with `upload`, sends the video it has to Fireshare. Nothing happens while the
 * gag already has a job running. The listing is read again when it ends, so the header shows the
 * new video or link; a failure is shown with Retry.
 */
function runGagJob(recording: string, gag: Gag, make: boolean, upload: HighlightUpload | null) {
  if (gagJobOf(useHighlights.getState().gagJobs, recording, gag.id)) return;
  const jobId = crypto.randomUUID();
  const phase = make ? "making" : "uploading";
  useHighlights.setState((s) => ({ gagJobs: [...s.gagJobs, { recording, gagId: gag.id, jobId, phase, fraction: 0 }] }));
  const change = (patch: Partial<GagJob>) =>
    useHighlights.setState((s) => ({ gagJobs: s.gagJobs.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j)) }));
  void runJob(
    (events) => commands.publishGagVideo(recording, gag.id, make, upload, jobId, events),
    make ? "export" : "upload",
    (e) => change({ phase: e.phase === "export" ? "making" : "uploading", fraction: e.fraction }),
  ).then(async (end) => {
    // Removes only the entry this job added.
    useHighlights.setState((s) => ({ gagJobs: s.gagJobs.filter((j) => j.jobId !== jobId) }));
    await refresh(recording);
    if (end.kind === "cancelled") return;
    if (end.kind === "failed") {
      const what = end.phase === "export" ? "make the video of" : "upload the video of";
      toast.error(new Error(`Could not ${what} “${gag.title}”: ${errorMessage(jobError(end))}`), [
        { label: "Retry", run: () => runGagJob(recording, gag, make, upload) },
      ]);
      return;
    }
    if (end.upload) {
      void refreshReviewStates();
      toast.success(`Uploaded “${gag.title}” to Fireshare`);
    } else if (make) toast.success(`Made the video of “${gag.title}”`);
  });
}

/** "Make video": joins the clips of `gag`'s kept members, in time order, into its video, replacing an earlier one. */
export function makeGagVideo(gag: Gag) {
  const { id: recording } = useHighlights.getState();
  if (recording) runGagJob(recording, gag, true, null);
}

/**
 * "Upload" on a gag header: sends the video `gag` has to Fireshare with the Fireshare game
 * remembered for `gameName` (the recording's game). Does nothing when Fireshare isn't connected.
 */
export function uploadGagVideo(gag: Gag, gameName: string) {
  const { id: recording } = useHighlights.getState();
  if (recording && isConfigured(useFireshare.getState().config)) runGagJob(recording, gag, false, { steamGame: gameName, game: null });
}
