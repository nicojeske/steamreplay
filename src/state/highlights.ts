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
  type Status,
  type TitledSegments,
  type Unapproved,
} from "../bindings";
import { gapsBetween, NO_STEPS, stepBy, type Steps, stepTaken } from "../lib/cuts";
import { couldNot, failedTo } from "../lib/failure";
import { Failure, IpcError, errorDetails, errorMessage, type Result, unwrap } from "../lib/ipc";
import { deedOfFailed } from "../lib/jobList";
import { jobError, runJob, type JobEnd, type JobRunning } from "../lib/jobs";
import { mixAlone } from "../lib/nightcap";
import { arrangeHighlights, gagOf, listedRecords, pendingAfter, stepPending } from "../lib/gagList";
import { outerBounds, trimSegments } from "../lib/suggestions";
import { fireshareJob, isConfigured, useFireshare } from "./fireshare";
import { loadHighlightCounts } from "./highlightCounts";
import { openPanel } from "./panels";
import { refreshReviewStates } from "./reviewStates";
import { toast, type ToastAction } from "./toasts";
import { useUi } from "./ui";
import {
  isTrimmed,
  movedRange,
  movedRecords,
  movedSegments,
  onFootage,
  onVideoMoved,
  sinceThen,
  TRIMMED,
  videoStart,
} from "./videoStart";
import { leaveMoment, reveal, useView } from "./view";

/** What the Highlights tab shows of the open recording. `loading` is only the first read of a recording. */
export type HighlightsState =
  | { kind: "loading" }
  | { kind: "ready"; listing: Listing }
  | { kind: "error"; message: string; details: string | undefined };

/**
 * A publish job of a record still under way: its clip exporting (`saving`) or uploading to Fireshare
 * (`uploading`), with progress (0..1). `jobId` is the job whose events it shows; `undone` once the dev
 * pressed Undo, which then puts things right. `saved`: what an approval saves, which the selection and
 * the title field can make differ from the record; not set for an upload only.
 */
export type InFlight = {
  recording: string;
  id: string;
  jobId: string;
  /** The highlight's title, as it is saved. */
  title: string;
  phase: "saving" | "uploading";
  fraction: number;
  undone?: boolean;
  saved?: TitledSegments;
};

/**
 * The selected record's segments as the dev reviews them (with the segments trimmed so far), and
 * the one the in/out selection is; `null`: the whole record, its outer range.
 *
 * The record owns the in/out selection while `selectionSeq` is still the view's: reviewing the record
 * or one of its segments makes it so, and moving an end keeps the owner. A whole new selection or
 * clearing it leaves it free, and a free selection stays free and doesn't touch the record. The one
 * exception is a Shift+drag over a record of a single segment (`dragNewSelection`).
 */
export type SegmentDraft = {
  id: string;
  segments: readonly Segment[];
  active: number | null;
  selectionSeq: number;
  /** The last trim since it is under review. */
  trim?: Trim;
  /** The `selectionSeq` of a free selection that an in or out point past the other end made of the record's: Undo goes back from it. */
  leftSeq?: number;
};

/** One trim, from the view's `trimSeq` and `selectionSeq` during it, with the record's segments and steps before it. */
type Trim = { trimSeq: number; selectionSeq: number; before: Pick<SegmentEdits, "segments" | "steps"> };

/** `SegmentDraft.selectionSeq` of a record that doesn't own the selection. */
const NOT_OWNED = -1;

/**
 * What the dev made of a suggestion, kept until it is approved or ignored: the segments as they last
 * were, the trims, cuts, drops and merges that Undo and Redo go through, and the title typed in the
 * approve picker (no step; absent: Claude's).
 * `status` is the record's when it was edited: once that changed, the edits are over.
 */
export type SegmentEdits = { status: Status; segments: readonly Segment[]; steps: Steps<readonly Segment[]>; title?: string };

/**
 * A gag video job still under way for running gag `gagId`: its clips being joined (`making`) or
 * its video uploading to Fireshare (`uploading`), with progress (0..1).
 */
export type GagJob = {
  recording: string;
  gagId: string;
  jobId: string;
  /** The running gag's title. */
  title: string;
  phase: "making" | "uploading";
  fraction: number;
};

/** A highlight or gag video job that failed, with what Retry needs to run it again (`retryFailed`). */
export type FailedJob = {
  jobId: string;
  recording: string;
  /** Of the highlight or the running gag. */
  title: string;
  /** The reason alone, with its technical details. */
  message: string;
  details?: string;
  /** When it failed (ms). */
  endedAt: number;
} & (
  | {
      /** The clip could not be saved, so the record is still as it was. */
      kind: "approve";
      id: string;
      /** The record's status when it was approved. */
      from: Status;
      /** The record's title when it was approved; `title` is the one the dev gave it. */
      recordTitle: string;
      people: string[];
      upload: HighlightUpload | null;
    }
  /** The record is kept, its upload failed. */
  | { kind: "upload"; id: string; gameName: string }
  | { kind: "gag"; gagId: string; make: boolean; upload: HighlightUpload | null }
);

type Store = {
  /** The recording the state belongs to. */
  id: string | null;
  state: HighlightsState;
  /** The suggestion the dev last selected. Cleared when another recording is opened. */
  selectedId: string | null;
  /** The selected record's segments under review; null with nothing selected. */
  draft: SegmentDraft | null;
  /** The edited suggestions of every recording opened so far, by `editsKey`. Not written to disk. */
  edits: Readonly<Record<string, SegmentEdits>>;
  /** The running gag the dev last clicked on its header; null when they selected a record instead. */
  selectedGagId: string | null;
  /** The running gag whose name field is open. */
  namingGagId: string | null;
  /** The running gags whose members the list hides. */
  collapsedGags: ReadonlySet<string>;
  /** Goes up with every selection of a suggestion, also of the selected one, so the list can scroll to it. */
  selectionCount: number;
  /** The record whose picker is open for approving. */
  approvingId: string | null;
  /** Approvals whose clip is still exporting or uploading. They outlive the open recording. */
  inFlight: readonly InFlight[];
  /** Gag video jobs still running. They outlive the open recording. */
  gagJobs: readonly GagJob[];
  /** Highlight and gag video jobs that failed, until they are retried or cleared. At most one of each record and gag. */
  failedJobs: readonly FailedJob[];
  /** Reads the recording's highlights file again. Keeps showing the old list while it reads. */
  load: (id: string) => Promise<void>;
};

export const useHighlights = create<Store>((set, get) => ({
  id: null,
  state: { kind: "loading" },
  selectedId: null,
  draft: null,
  edits: {},
  selectedGagId: null,
  namingGagId: null,
  collapsedGags: new Set<string>(),
  selectionCount: 0,
  approvingId: null,
  inFlight: [],
  gagJobs: [],
  failedJobs: [],
  load: async (id) => {
    if (get().id !== id)
      set({
        id,
        state: { kind: "loading" },
        selectedId: null,
        draft: null,
        selectedGagId: null,
        namingGagId: null,
        collapsedGags: new Set(),
        approvingId: null,
      });
    let state: HighlightsState;
    try {
      state = {
        kind: "ready",
        listing: await readListing(id),
      };
    } catch (e) {
      state = { kind: "error", message: errorMessage(e), details: errorDetails(e) };
    }
    // The recording may have changed while reading.
    if (get().id !== id) return;
    set({ state });
    if (state.kind !== "ready") return;
    const { selectedId } = get();
    if (selectedId !== null && !state.listing.records.some((r) => r.id === selectedId)) set({ selectedId: null, draft: null });
    dropDecidedEdits(id, state.listing.records);
  },
}));

/** The records of `recording` as on disk, with the times their footage has now. */
async function readListing(recording: string): Promise<Listing> {
  const offsetS = videoStart(recording);
  const listing = await unwrap(commands.getHighlights(recording, offsetS));
  // The video start can have moved while reading.
  return { ...listing, records: movedRecords(listing.records, sinceThen(recording, offsetS)) };
}

const editsKey = (recording: string, id: string) => `${recording}/${id}`;

onVideoMoved((recording, byS) => {
  const move = (segments: readonly Segment[]) => movedSegments(segments, byS);
  const steps = ({ past, future }: SegmentEdits["steps"]) => ({ past: past.map(move), future: future.map(move) });
  useHighlights.setState((s) => ({
    ...(s.id === recording && {
      state: s.state.kind === "ready" ? { ...s.state, listing: { ...s.state.listing, records: movedRecords(s.state.listing.records, byS) } } : s.state,
      draft: s.draft && movedDraft(s.draft, move, steps),
    }),
    edits: Object.fromEntries(
      Object.entries(s.edits).map(([key, e]) =>
        key.startsWith(editsKey(recording, "")) ? [key, { ...e, segments: move(e.segments), steps: steps(e.steps) }] : [key, e],
      ),
    ),
    inFlight: s.inFlight.map((x) => (x.recording === recording && x.saved ? { ...x, saved: movedRange(x.saved, byS) } : x)),
  }));
});

/** `draft` with the segments whose footage is still there; null without any. The view takes the selection along (`moveTimes`). */
function movedDraft(
  draft: SegmentDraft,
  move: (segments: readonly Segment[]) => Segment[],
  steps: (steps: SegmentEdits["steps"]) => SegmentEdits["steps"],
): SegmentDraft | null {
  const segments = onFootage(move(draft.segments));
  if (segments.length === 0) return null;
  // The oldest ones go first.
  const gone = draft.segments.length - segments.length;
  const { trim, active } = draft;
  return {
    ...draft,
    segments,
    active: active === null ? null : Math.max(0, active - gone),
    trim: trim && { ...trim, before: { segments: onFootage(move(trim.before.segments)), steps: steps(trim.before.steps) } },
  };
}

/** What the dev made of `r`, a record of the open recording; undefined when it is as on disk. */
function editsOf(r: HighlightRecord): SegmentEdits | undefined {
  const { id, edits } = useHighlights.getState();
  return id === null ? undefined : edits[editsKey(id, r.id)];
}

function setEdits(r: HighlightRecord, segments: readonly Segment[], steps: SegmentEdits["steps"]) {
  const { id } = useHighlights.getState();
  if (id !== null) storeEdits(id, r, segments, steps);
}

function storeEdits(recording: string, r: HighlightRecord, segments: readonly Segment[], steps: SegmentEdits["steps"]) {
  const key = editsKey(recording, r.id);
  useHighlights.setState((s) => ({
    edits: { ...s.edits, [key]: { ...s.edits[key], status: r.status, segments, steps } },
  }));
}

/** The title the dev typed for `r`, a record of the open recording; undefined when it is Claude's. */
export const keptTitle = (r: HighlightRecord): string | undefined => editsOf(r)?.title;

/** Keeps `title` as the one typed for `r`; a blank one, or Claude's, keeps none. */
export function keepTitle(r: HighlightRecord, title: string) {
  const { id } = useHighlights.getState();
  if (id === null) return;
  const key = editsKey(id, r.id);
  const typed = title.trim() && title !== r.title ? title : undefined;
  useHighlights.setState((s) => ({
    edits: { ...s.edits, [key]: { status: r.status, ...madeOf(r), title: typed } },
  }));
}

/** The segments of `r`, a record of `recording`, as they are now: on screen while that is the open one, else as the dev left them. */
function segmentsNow(recording: string, r: HighlightRecord): Segment[] {
  const { id, edits } = useHighlights.getState();
  if (id === recording) return [...shownSegments(r)];
  const left = edits[editsKey(recording, r.id)];
  return [...(left?.status === r.status ? left.segments : r.segments)];
}

/** Drops the edits of `recording`'s records that are gone from `records` or were approved or ignored since. */
function dropDecidedEdits(recording: string, records: readonly HighlightRecord[]) {
  const status = new Map(records.map((r) => [editsKey(recording, r.id), r.status]));
  useHighlights.setState((s) => ({
    edits: Object.fromEntries(
      Object.entries(s.edits).filter(([key, e]) => !key.startsWith(editsKey(recording, "")) || status.get(key) === e.status),
    ),
  }));
}

const sameApproval = (recording: string, id: string) => (x: InFlight) =>
  x.recording === recording && x.id === id;

/** The approval of record `id` of `recording` that is under way; undefined when none is. */
export const inFlightOf = (
  inFlight: readonly InFlight[],
  recording: string,
  id: string,
) => inFlight.find(sameApproval(recording, id));

/** Forgets the failed jobs that `over` picks. */
function forgetFailed(over: (job: FailedJob) => boolean) {
  useHighlights.setState((s) => ({ failedJobs: s.failedJobs.filter((j) => !over(j)) }));
}

/** The failed job of record `id` of `recording`. */
const failedOf = (recording: string, id: string) => (j: FailedJob) => j.kind !== "gag" && j.recording === recording && j.id === id;

/** Shows `job` as the publish job of its record, in place of an earlier one. */
function startInFlight(job: InFlight) {
  forgetFailed(failedOf(job.recording, job.id));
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

export const isInFlight = (recording: string, id: string) =>
  inFlightOf(useHighlights.getState().inFlight, recording, id) !== undefined;

/** Reads the open recording's highlights again after they could not be read. */
export function retryHighlights() {
  const { id, load } = useHighlights.getState();
  if (id === null) return;
  useHighlights.setState({ state: { kind: "loading" } });
  void load(id);
}

/**
 * Recording `id` is shown: opened, or back from a clip of it, where the record selected before still
 * is (`load` drops the selection of another recording, and of a record that is gone).
 */
export function showHighlights(id: string) {
  useView.getState().setCutFrom(null);
  useHighlights.setState({ selectedGagId: null, namingGagId: null, approvingId: null });
  void useHighlights.getState().load(id);
}

/**
 * Reads the open recording's highlights when it opens and whenever the window is focused again
 * (so a gather run that finished meanwhile shows up). Mounted with the editor, so the timeline
 * lane works whatever the right column shows.
 */
export function useLoadHighlights(id: string) {
  useEffect(() => {
    showHighlights(id);
    const load = () => void useHighlights.getState().load(id);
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

/** True while the in/out selection of `view` is the one of `draft`'s record. */
const owns = (draft: SegmentDraft, view: { selectionSeq: number } = useView.getState()) => draft.selectionSeq === view.selectionSeq;

/** The selected pending or ignored suggestion while the in/out selection is its. */
export function owningSuggestion(): HighlightRecord | undefined {
  const r = selectedRecord();
  const draft = r && selectedDraft(r);
  return r && r.status !== "kept" && draft && owns(draft) ? r : undefined;
}

/**
 * The suggestion that Undo and Redo step through: the one that owns the in/out selection, also
 * after an in or out point was set outside it.
 */
export function suggestionToStep(): HighlightRecord | undefined {
  const r = selectedRecord();
  const leftSeq = r && r.status !== "kept" ? selectedDraft(r)?.leftSeq : undefined;
  return leftSeq !== undefined && leftSeq === useView.getState().selectionSeq ? r : owningSuggestion();
}

/**
 * The segments approving `r` would save now: its segments under review with the in/out selection
 * applied to the segment it is (see `trimSegments`). Null, so approving is refused, when the
 * selection is outside that segment or `r` is selected and the selection is free.
 */
export function savedSegments(r: HighlightRecord): Segment[] | null {
  const draft = selectedDraft(r);
  if (draft && !owns(draft)) return null;
  const { segments, active } = draft ?? { segments: onFootage(editsOf(r)?.segments ?? r.segments), active: null };
  if (segments.length === 0) return null;
  const { inS, outS } = useView.getState();
  return trimSegments(segments, active, inS, outS);
}

/**
 * The segments to show of `r`: while it is selected, those approving would save; else, or when
 * approving would be refused, as the dev left them.
 */
export function shownSegments(r: HighlightRecord): readonly Segment[] {
  const draft = selectedDraft(r);
  return (draft && savedSegments(r)) ?? editsOf(r)?.segments ?? draft?.segments ?? r.segments;
}

const sameSegments = (a: readonly Segment[], b: readonly Segment[]) =>
  a.length === b.length && a.every((s, i) => s.startS === b[i].startS && s.endS === b[i].endS);

/** True while the dev's edits make other segments of `r`, a pending or ignored suggestion, than the stored ones. */
export function isChanged(r: HighlightRecord): boolean {
  const edits = editsOf(r);
  return edits?.status === r.status && !sameSegments(edits.segments, r.segments);
}

/**
 * The segments of `r` as the dev left them, as far as their footage is there, and the steps to there.
 * All of them when it is all gone. Unlike `shownSegments`, not clamped to the recording's end.
 */
function madeOf(r: HighlightRecord): Trim["before"] {
  const { segments, steps } = editsOf(r) ?? { segments: r.segments, steps: NO_STEPS };
  return { segments: isTrimmed(segments) ? segments : onFootage(segments), steps };
}

/** Whether the footage of `r`, as the dev left it, is all gone: there is nothing to play or to save. */
const isGone = (r: HighlightRecord) => isTrimmed(madeOf(r).segments);

/** The trim of `r` that the view is in; a new one starts from what the dev made of `r` until now. */
function currentTrim(r: HighlightRecord, draft: SegmentDraft): Trim {
  const { trimSeq, selectionSeq } = useView.getState();
  const { trim } = draft;
  return trim?.trimSeq === trimSeq && trim.selectionSeq === selectionSeq ? trim : { trimSeq, selectionSeq, before: madeOf(r) };
}

/**
 * Keeps what the in/out selection makes of `r`, the suggestion of `draft`, as one step for Undo per
 * trim. A trim that has come back to where it started, or is outside the suggestion, is none.
 */
function keepTrim(r: HighlightRecord, draft: SegmentDraft) {
  const trim = currentTrim(r, draft);
  useHighlights.setState({ draft: { ...draft, trim } });
  const { segments, steps } = trim.before;
  const trimmed = savedSegments(r);
  if (trimmed && !sameSegments(trimmed, segments)) setEdits(r, trimmed, stepTaken(steps, segments));
  else if (editsOf(r)) setEdits(r, segments, steps);
}

useView.subscribe((s, prev) => {
  const r = selectedRecord();
  const draft = r && selectedDraft(r);
  // Footage that was trimmed takes its times along, which is no trim of the suggestion.
  if (!draft || r.status === "kept" || s.movedSeq !== prev.movedSeq) return;
  if (s.selectionSeq !== prev.selectionSeq) {
    // Not cleared or replaced by another one, but an in or out point set past the other end.
    const left = s.trimSeq !== prev.trimSeq && (owns(draft, prev) || draft.leftSeq === prev.selectionSeq);
    if (left) useHighlights.setState({ draft: { ...draft, leftSeq: s.selectionSeq } });
    return;
  }
  // A corrected duration clamps the selection, which is no trim.
  if (owns(draft, s) && s.durationS === prev.durationS && (s.inS !== prev.inS || s.outS !== prev.outS)) keepTrim(r, draft);
});

/** Selects `r` with `segments` under review; the in/out selection is segment `active`, or their outer range with the gaps cut out. */
function review(r: HighlightRecord, segments: readonly Segment[], active: number | null = null) {
  const { startS, endS } = active === null ? outerBounds({ segments }) : segments[active];
  useView.getState().setSelection(startS, endS, active === null ? gapsBetween(segments) : []);
  leaveMoment();
  const { selectionSeq } = useView.getState();
  useHighlights.setState({ selectedId: r.id, selectedGagId: null, draft: { id: r.id, segments, active, selectionSeq }, approvingId: null });
}

/**
 * Moves the far end of a Shift+drag started at `anchorS` to `t`. The new selection is free, except
 * that over the selected pending or ignored suggestion, when that is a single segment, it retimes it.
 */
export function dragNewSelection(anchorS: number, t: number) {
  useView.getState().dragSelection(anchorS, t);
  const r = selectedRecord();
  const draft = r && selectedDraft(r);
  if (!draft || r.status === "kept") return;
  const trim = currentTrim(r, draft);
  const { segments } = trim.before;
  if (segments.length !== 1) return;
  const { inS, outS, selectionSeq } = useView.getState();
  const over = trimSegments(segments, null, inS, outS) !== null;
  keepTrim(r, { id: r.id, segments, active: null, selectionSeq: over ? selectionSeq : NOT_OWNED, trim });
}

/** Before `r` gets selected: opens its running gag if that is collapsed, and counts the selection. */
function enter(r: HighlightRecord) {
  const { state } = useHighlights.getState();
  const gag = state.kind === "ready" ? gagOf(state.listing.gags, r.id) : undefined;
  useHighlights.setState((s) => {
    const collapsedGags = new Set(s.collapsedGags);
    if (gag) collapsedGags.delete(gag.id);
    return { collapsedGags, selectionCount: s.selectionCount + 1 };
  });
}

/** Selects `r`, whose footage is all gone: nothing to play and no in/out selection, and says so. */
function selectGone(r: HighlightRecord) {
  enter(r);
  useView.getState().clearSelection();
  leaveMoment();
  useHighlights.setState({ selectedId: r.id, selectedGagId: null, draft: null, approvingId: null });
  toast.infoOnce(TRIMMED);
}

/** Makes the suggestion, as the dev left it, the in/out selection, seeks to its start and plays. */
export function selectHighlight(r: HighlightRecord) {
  if (isGone(r)) return selectGone(r);
  const view = useView.getState();
  const { segments } = madeOf(r);
  enter(r);
  review(r, segments);
  view.seek(segments[0].startS);
  view.setSkips(gapsBetween(segments));
  reveal(segments[0].startS);
  view.requestPlay();
}

/**
 * Makes segment `i` of `r` (as shown) the in/out selection, keeping the segments trimmed so far,
 * so changing in/out changes that segment; seeks to its start and plays. Selects `r` if it isn't.
 */
export function selectSegment(r: HighlightRecord, i: number) {
  const shown = shownSegments(r);
  const segments = onFootage(shown);
  if (!shown[i]) return;
  // Those whose footage is gone are the first ones.
  const active = i - (shown.length - segments.length);
  const segment = segments[active];
  if (!segment) return void toast.infoOnce(TRIMMED);
  enter(r);
  review(r, segments, active);
  const view = useView.getState();
  view.seek(segment.startS);
  reveal(segment.startS);
  view.requestPlay();
}

/**
 * Makes `segments` those of `r` (selecting it) as one step for Undo: in/out is their outer range.
 */
export function editSegments(r: HighlightRecord, segments: readonly Segment[]) {
  const before = madeOf(r);
  review(r, segments);
  setEdits(r, segments, stepTaken(before.steps, before.segments));
}

/** After an undo, redo, drop or merge, playback goes on in `after`, skipping its gaps: from the next segment when what played, in `before`, is not in it. */
export function playOn(before: readonly Segment[], after: readonly Segment[]) {
  const view = useView.getState();
  const t = view.playheadS;
  const isIn = (segments: readonly Segment[]) => segments.some((s) => t >= s.startS && t < s.endS);
  if (isIn(before) && !isIn(after)) view.seek((after.find((s) => s.startS > t) ?? after[after.length - 1]).startS);
  view.setSkips(gapsBetween(after));
}

/**
 * Undoes (`-1`) or redoes (`1`) a trim, cut, drop or merge of `r`. While the selection is outside
 * `r`, Undo first brings back what `r` was before. False when there is nothing to do.
 */
export function stepSegments(r: HighlightRecord, dir: -1 | 1): boolean {
  const { segments: before, steps } = madeOf(r);
  const outside = dir === -1 && savedSegments(r) === null;
  const step = outside ? { state: before, steps } : stepBy(steps, before, dir);
  if (!step) return false;
  const { state } = step;
  // The segment that is the selection stays it, unless there are more or fewer now.
  const draft = selectedDraft(r);
  const active = draft && draft.segments.length === state.length && before.length === state.length ? draft.active : null;
  review(r, state, active);
  if (!outside) setEdits(r, state, step.steps);
  // One segment plays on past its end, as when it is selected.
  if (active === null) playOn(before, state);
  return true;
}

/** Forgets what the dev made of record `id`; while it is selected, it is under review as on disk again. */
function forgetEdits(recording: string, id: string) {
  const key = editsKey(recording, id);
  useHighlights.setState((s) => ({ edits: Object.fromEntries(Object.entries(s.edits).filter(([k]) => k !== key)) }));
  const r = selectedRecord();
  if (useHighlights.getState().id !== recording || r?.id !== id) return;
  const owned = savedSegments(r) !== null;
  const draft = selectedDraft(r);
  // A selection that isn't taken over stays whose it was.
  useHighlights.setState({ draft: owned || !draft ? null : { ...draft, segments: onFootage(r.segments), active: null } });
  if (owned && !isTrimmed(r.segments)) review(r, onFootage(r.segments));
}

/** Drops segment `i` of `r` (as shown), keeping the others as trimmed so far; the last one left stays. */
export function dropSegment(r: HighlightRecord, i: number) {
  const segments = shownSegments(r);
  if (segments.length < 2 || !segments[i]) return;
  const left = segments.filter((_, j) => j !== i);
  editSegments(r, left);
  playOn(segments, left);
}

/** Merges the segments of `r` (as shown) into one continuous range, from the first start to the last end. */
export function mergeSegments(r: HighlightRecord) {
  const segments = shownSegments(r);
  const merged = [outerBounds({ segments })];
  editSegments(r, merged);
  playOn(segments, merged);
}

/** Brings the stored segments of `r` back, as one more step for Undo. */
export function restoreSegments(r: HighlightRecord) {
  const { segments } = madeOf(r);
  const stored = onFootage(r.segments);
  if (stored.length === 0) return void toast.infoOnce(TRIMMED);
  editSegments(r, stored);
  playOn(segments, stored);
}

/** The open recording's records in the order the Highlights tab lists them; empty while it is not read. */
function recordsAsListed(): HighlightRecord[] {
  const { state } = useHighlights.getState();
  if (state.kind !== "ready") return [];
  const { highlightsSort, highlightsShowIgnored } = useUi.getState();
  return listedRecords(arrangeHighlights(state.listing.records, state.listing.gags, highlightsSort, highlightsShowIgnored));
}

const idsAsListed = () => recordsAsListed().map((r) => r.id);

/** Selects the next (`1`) or previous (`-1`) pending suggestion as the list shows them. */
export function stepHighlight(dir: 1 | -1) {
  const next = stepPending(recordsAsListed(), useHighlights.getState().selectedId, dir);
  if (next) selectHighlight(next);
}

/**
 * After deciding record `decided`, selects and plays the next pending suggestion that isn't already
 * being approved (none: stays). `before` is the list's order when it was decided.
 */
function moveOn(recording: string, decided: string, before: readonly string[]) {
  if (useHighlights.getState().id !== recording) return;
  const next = pendingAfter(before, decided, (id) =>
    currentRecords().find((r) => r.id === id && r.status === "suggested" && !isInFlight(recording, id)),
  );
  if (next) selectHighlight(next);
}

/** One decision at a time: a key pressed again while one runs would act on the old list. */
let decisionInFlight = false;

/** Reads `recording`'s counts again for the library, and its file if it is still the open one. */
async function refresh(recording: string) {
  void loadHighlightCounts([recording]);
  if (useHighlights.getState().id === recording)
    await useHighlights.getState().load(recording);
}

/**
 * Runs a decision on `recording`'s file, then reads the file again whatever came of it. A failure
 * (a record gone or changed on disk, an unreadable file) is shown as `onError` says. The record as written when the decision went through, else null.
 */
async function decide<T>(
  recording: string,
  command: Promise<Result<T>>,
  onError: (e: unknown) => void,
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

/** For `decide`: a toast that says `what` could not be done, and why. */
const saysNot = (what: string) => (e: unknown) => void toast.error(failedTo(what, e));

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
  const before = idsAsListed();
  const offsetS = videoStart(recording);
  void (async () => {
    const ignored = await decide(
      recording,
      commands.ignoreHighlight(recording, offsetS, r.id),
      saysNot(`ignore “${r.title}”`),
    );
    decisionInFlight = false;
    if (!ignored) return;
    forgetEdits(recording, r.id);
    toast.success(`Ignored “${r.title}”`, [
      { label: "Undo", run: () => void restore(recording, r, offsetS) },
    ]);
    moveOn(recording, r.id, before);
  })();
  return true;
}

/** Undo of an ignore: `r`, with the times of video start `offsetS`, is pending again, and selected if its recording is still open. */
async function restore(recording: string, r: HighlightRecord, offsetS: number): Promise<HighlightRecord | null> {
  const restored = await decide(
    recording,
    commands.restoreHighlight(recording, videoStart(recording), r.id, null),
    saysNot(`bring “${r.title}” back`),
  );
  if (restored) forgetEdits(recording, r.id);
  if (restored && useHighlights.getState().id === recording) selectHighlight(movedRange(r, sinceThen(recording, offsetS)));
  return restored;
}

/**
 * Undo of an approve: Rust cancels its job if it still runs (an export, or an upload), waits for it
 * to end, and puts `r` back among the suggestions with `before` if the approve kept it; an upload the
 * server already finished keeps its link. Selects `r` again and says so when the video is on
 * Fireshare anyway. `offsetS`: the video start when `r` was approved.
 */
async function undoApprove(
  recording: string,
  r: HighlightRecord,
  offsetS: number,
  title: string,
) {
  const before: TitledSegments = { segments: r.segments, title: r.title };
  useHighlights.setState((s) => ({
    inFlight: s.inFlight.map((x) =>
      sameApproval(recording, r.id)(x) ? { ...x, undone: true } : x,
    ),
  }));
  const restored = await decide(
    recording,
    commands.undoHighlightApprove(recording, offsetS, r.id, before),
    saysNot(`undo approving “${title}”`),
  );
  forgetEdits(recording, r.id);
  // Its upload may have failed; with the approve undone there is nothing to retry.
  forgetFailed(failedOf(recording, r.id));
  if (useHighlights.getState().id === recording)
    selectHighlight(movedRange(r, sinceThen(recording, offsetS)));
  if (restored?.fireshareUrl)
    toast.info(`Undone; “${title}” is still on Fireshare`);
}

/** The hint when the in/out selection is not in the suggestion it should change. */
export const OUTSIDE_SUGGESTION = "Selection is outside this suggestion";

/**
 * Opens the picker for approving `r` (a suggestion or an ignored record); the current in/out
 * selection sets the segment it is (see `savedSegments`). Without a selection, the selected record
 * is selected again first. False when `r` is missing or kept, its clip is already still saving or
 * uploading, or there is no selection and `r` isn't the selected one. A selection
 * outside that segment, or a free one while `r` is selected, is refused with a hint and left as
 * it is (true: the key was handled).
 */
export function openApproveFor(r: HighlightRecord | undefined): boolean {
  const { id: recording, selectedId } = useHighlights.getState();
  if (!recording || !r || r.status === "kept" || isInFlight(recording, r.id)) return false;
  if (isGone(r)) {
    toast.infoOnce(TRIMMED);
    return true;
  }
  const { inS, outS } = useView.getState();
  if (inS === null || outS === null) {
    // The row still shows as selected (a moment or a marker was gone to since): take its range again.
    if (selectedId !== r.id) return false;
    selectHighlight(r);
  }
  if (!savedSegments(r)) {
    toast.info(OUTSIDE_SUGGESTION);
    return true;
  }
  // The picker is in its row.
  openPanel("highlights");
  useHighlights.setState({ approvingId: r.id });
  return true;
}

export function cancelApprove() {
  useHighlights.setState({ approvingId: null });
}

// The sweep's keys and C pause while the picker is open, so it doesn't stay open out of sight.
useUi.subscribe((ui) => {
  if (useHighlights.getState().approvingId !== null && !(ui.rightOpen && ui.topTab === "highlights")) cancelApprove();
});

/** What the approve picker settled for Fireshare. */
export type FireshareChoice = {
  /** The recording's Steam game, whose remembered Fireshare game the upload uses. */
  gameName: string;
  /** The picked tag names; `null` when the tags did not load: no people, and the remembered ones stay. */
  people: string[] | null;
  /** The picked Fireshare game (`null`: no game); left out when it was not asked. */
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
  // The selection can change while the picker is open.
  if (!segments) toast.info(OUTSIDE_SUGGESTION);
  if (!recording || !segments) return;
  const before = idsAsListed();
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
    unwrap(commands.setFireshareGame(gameName, recording, game ?? NO_GAME)).catch(
      (e: unknown) => console.warn("could not remember the Fireshare game", e),
    );
  }
  // The export hasn't changed the list yet, but `r` is passed over: it is in flight now.
  moveOn(recording, r.id, before);
}

/**
 * Approves `r` with `saved` and `people` as one publish job: exports the clip and keeps the record,
 * then uploads it when `upload` is given and Fireshare is connected. Undo cancels the job, or restores
 * the record with the range and title it had. A failed export leaves it as it was, a failed upload
 * leaves it kept without a link; both stay as a failed job, with Retry.
 */
function approve(
  recording: string,
  r: HighlightRecord,
  saved: TitledSegments,
  people: string[],
  upload: HighlightUpload | null,
) {
  const jobId = crypto.randomUUID();
  const offsetS = videoStart(recording);
  const undo: ToastAction[] = [
    {
      label: "Undo",
      run: () => void undoApprove(recording, r, offsetS, saved.title),
    },
  ];
  // Kept as the suggestion's own, so that a Retry finds the trim also with another record selected.
  storeEdits(recording, r, saved.segments, useHighlights.getState().edits[editsKey(recording, r.id)]?.steps ?? NO_STEPS);
  startInFlight({ recording, id: r.id, jobId, title: saved.title, phase: "saving", fraction: 0, saved });
  const toastId = toast.success(`Saving “${saved.title}”…`, undo);
  // Still offers Undo, which now restores the record.
  const approved = () =>
    toast.replaceSuccess(toastId, `Approved “${saved.title}”`, undo);
  const show = showRunning(jobId);
  // Kept from the job's end on, where its entry goes: the word of the Mix alone can arrive after it.
  let undoneAtEnd = false;

  void fireshareJob(runJob(
    (events) =>
      commands.publishHighlight(
        recording,
        offsetS,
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
    () => {
      const entry = jobOf(jobId);
      if (!(entry ? entry.undone : undoneAtEnd)) toast.info(mixAlone(saved.title));
    },
  )).then(async (end) => {
    const kept = end.kind === "done" || (end.kind === "failed" ? end.phase === "upload" : jobOf(jobId)?.phase === "uploading");
    // A kept record's entry stays until the file is read, so that its clip counts throughout.
    if (kept) await refresh(recording);
    const entry = endJob(jobId);
    undoneAtEnd = !!entry?.undone;
    if (!kept) await refresh(recording);
    // Undo puts things right.
    if (entry?.undone) return;
    if (kept && entry?.phase === "saving") approved();
    if (end.kind === "cancelled") {
      if (kept) return;
      // Cancelled just after its clip was saved, it is kept all the same, which only the file tells.
      if (await isKept(recording, r.id)) approved();
      else toast.dismiss(toastId);
    } else if (end.kind === "done") {
      if (end.upload) void refreshReviewStates();
    } else if (end.phase === "export") {
      toast.dismiss(toastId);
      jobFailed(
        { kind: "approve", jobId, recording, id: r.id, title: saved.title, from: r.status, recordTitle: r.title, people, upload },
        end,
      );
    } else if (upload) uploadFailed(jobId, recording, r.id, saved.title, upload.steamGame, end);
  });
}

/** Whether record `id` of `recording` is kept in the file; false when that can't be read. */
async function isKept(recording: string, id: string): Promise<boolean> {
  try {
    const { records } = await readListing(recording);
    return records.some((r) => r.id === id && r.status === "kept");
  } catch {
    return false;
  }
}

type FailedEnd = Extract<JobEnd, { kind: "failed" }>;
/** Without the fields that `jobFailed` fills in. */
type NewFailedJob = FailedJob extends infer J ? (J extends FailedJob ? Omit<J, "message" | "details" | "endedAt"> : never) : never;

/** Keeps `job` as failed and says so, with Retry. */
function jobFailed(job: NewFailedJob, end: FailedEnd) {
  const { message, details } = jobError(end);
  useHighlights.setState((s) => ({ failedJobs: [...s.failedJobs, { ...job, message, details, endedAt: Date.now() }] }));
  toast.jobFailed(job.jobId, new Failure(couldNot(deedOfFailed(job), job.title, message), details), () => void retryFailed(job.jobId));
}

/**
 * Runs failed job `jobId` again on what is stored of its record or running gag now, whichever
 * recording is open. If there is nothing left to retry, it says so and the job is gone. Nothing for
 * a job that was cleared or is running again.
 */
export async function retryFailed(jobId: string) {
  const find = () => useHighlights.getState().failedJobs.find((j) => j.jobId === jobId);
  const job = find();
  if (!job) return;
  let listing: Listing;
  try {
    listing = await readListing(job.recording);
  } catch (e) {
    toast.error(failedTo(`retry “${job.title}”`, e));
    return;
  }
  // Cleared or run again while the file was read.
  if (!find()) return;
  const nothing = (why: string) => {
    clearFailed(jobId);
    toast.info(`Nothing to retry: ${why}`);
  };
  if (job.kind === "gag") {
    const gag = listing.gags.find((g) => g.id === job.gagId);
    if (gag) runGagJob(job.recording, gag, job.make, job.upload);
    else nothing(`the running gag “${job.title}” is gone`);
    return;
  }
  const r = listing.records.find((x) => x.id === job.id);
  if (!r) nothing(`“${job.title}” is gone`);
  else if (job.kind === "approve") {
    const title = r.title === job.recordTitle ? job.title : r.title;
    const segments = [...onFootage(segmentsNow(job.recording, r))];
    if (r.status === job.from && segments.length === 0) nothing(`the footage of “${job.title}” is no longer in the recording`);
    else if (r.status === job.from) approve(job.recording, r, { segments, title }, job.people, job.upload);
    else nothing(`“${job.title}” is ${r.status === "kept" ? "already kept" : r.status === "ignored" ? "ignored now" : "pending again"}`);
  } else if (r.status === "kept") upload(job.recording, r.id, r.title, job.gameName);
  else nothing(`“${job.title}” is no longer kept`);
}

/** Forgets failed job `jobId`, by default all of them. */
export function clearFailed(jobId?: string) {
  forgetFailed((j) => jobId === undefined || j.jobId === jobId);
}

/**
 * Cancels the running highlight or gag video job `jobId`. A highlight being saved stays pending, one
 * being uploaded stays kept without a link, and a running gag keeps the video it had.
 */
export function cancelHighlightJob(jobId: string) {
  void commands.cancelJob(jobId);
}

/** Keeps the failed upload of record `id`, with Retry of the upload. */
function uploadFailed(jobId: string, recording: string, id: string, title: string, gameName: string, end: FailedEnd) {
  jobFailed({ kind: "upload", jobId, recording, id, title, gameName }, end);
}

/**
 * Uploads record `id` of `recording` as a publish job from the upload step, with the Fireshare game
 * remembered for `gameName`. Rust reads the record as it is now: one that was undone or un-approved
 * meanwhile is not uploaded, and a re-approved title and people are the current ones. A failure
 * leaves the record kept without a link ("not on Fireshare") and a failed job. Nothing happens while the
 * record is already saving or uploading.
 */
function upload(recording: string, id: string, title: string, gameName: string) {
  if (isInFlight(recording, id)) return;
  const jobId = crypto.randomUUID();
  startInFlight({ recording, id, jobId, title, phase: "uploading", fraction: 0 });
  void fireshareJob(runJob(
    (events) =>
      commands.publishHighlight(
        recording,
        videoStart(recording),
        id,
        null,
        { steamGame: gameName, game: null },
        jobId,
        events,
      ),
    "upload",
    showRunning(jobId),
  )).then(async (end) => {
    endJob(jobId);
    await refresh(recording);
    if (end.kind === "failed") uploadFailed(jobId, recording, id, title, gameName, end);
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

/**
 * Un-approves kept highlight `r`: it is ignored again and its clip is deleted once the toast's Undo is
 * no longer offered; a video on Fireshare stays there.
 */
export async function unapprove(r: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  const offsetS = videoStart(recording);
  const unapproved = await decide(
    recording,
    commands.unapproveHighlight(recording, offsetS, r.id),
    saysNot(`un-approve “${r.title}”`),
  );
  if (!unapproved) return;
  const { record, setAside } = unapproved;
  const text = `Un-approved “${record.title}”; its clip ${setAside ? "is deleted" : "was gone already"}${record.fireshareUrl ? ", but the video is still on Fireshare" : ""}`;
  if (setAside) offerUndoUnapprove(recording, offsetS, unapproved, setAside.file, (undo) => toast.success(text, undo));
  else toast.info(text);
}

/** Shows a toast (`show`) with Undo of an un-approve, and deletes the clip set aside as `file` when that toast goes without it. */
function offerUndoUnapprove(recording: string, offsetS: number, unapproved: Unapproved, file: string, show: (undo: ToastAction[]) => number) {
  let pressed = false;
  const run = () => {
    pressed = true;
    void undoUnapprove(recording, offsetS, unapproved, file);
  };
  toast.whenGone(show([{ label: "Undo", run }]), () => {
    if (!pressed) discardSetAside(file);
  });
}

/** Undo of an un-approve: the record is kept again with its clip, unless it changed since. After another failure Undo is offered again. */
async function undoUnapprove(recording: string, offsetS: number, unapproved: Unapproved, file: string) {
  const kept = await decide(recording, commands.undoUnapproveHighlight(recording, offsetS, unapproved), (e) => {
    const failure = failedTo(`undo un-approving “${unapproved.record.title}”`, e);
    if (e instanceof IpcError && (e.kind === "conflict" || e.kind === "notFound")) {
      toast.error(failure);
      discardSetAside(file);
    } else offerUndoUnapprove(recording, offsetS, unapproved, file, (undo) => toast.error(failure, undo));
  });
  if (kept) forgetEdits(recording, kept.id);
}

function discardSetAside(file: string) {
  // One that stays is deleted at the next start.
  unwrap(commands.discardSetAsideClip(file)).catch((e: unknown) => console.warn("could not delete the clip set aside", e));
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

/** The records of recording `id` while it is the open one and read, else null. */
export function useRecords(id: string): readonly HighlightRecord[] | null {
  return useHighlights((s) => (s.id === id && s.state.kind === "ready" ? s.state.listing.records : null));
}

/** Renders again when `shownSegments` can say something else of any record: for what draws them all. */
export function useShownSegmentChanges() {
  useHighlights((s) => s.draft);
  useHighlights((s) => s.edits);
  useView((s) => s.inS);
  useView((s) => s.outS);
  useView((s) => s.selectionSeq);
}

/** The segments to show of `r` (see `shownSegments`), kept current while it is selected and trimmed. */
export function useShownSegments(r: HighlightRecord): readonly Segment[] {
  const selected = useHighlights((s) => s.selectedId === r.id);
  useHighlights((s) => (selected ? s.draft : null));
  useHighlights((s) => (s.id === null ? undefined : s.edits[editsKey(s.id, r.id)]));
  useView((s) => (selected ? s.inS : null));
  useView((s) => (selected ? s.outS : null));
  useView((s) => (selected ? s.selectionSeq : null));
  return shownSegments(r);
}

/** `isChanged`, kept current. */
export function useIsChanged(r: HighlightRecord): boolean {
  return useHighlights(() => isChanged(r));
}

/** The index of `r`'s segment that is the in/out selection; null while none is (or `r` isn't selected). */
export function useActiveSegment(r: HighlightRecord): number | null {
  const seq = useView((s) => s.selectionSeq);
  return useHighlights((s) => (s.selectedId === r.id && s.draft?.id === r.id && s.draft.selectionSeq === seq ? s.draft.active : null));
}

// ---- Running gags ----

/** Hides the members of running gag `gagId` in the list, or shows them again. */
export function toggleGag(gagId: string) {
  useHighlights.setState((s) => {
    const collapsedGags = new Set(s.collapsedGags);
    if (!collapsedGags.delete(gagId)) collapsedGags.add(gagId);
    return { collapsedGags };
  });
}

/** Selects running gag `gag`: its members are marked on the timeline lane. The selected record stays. */
export function selectGag(gag: Gag) {
  useHighlights.setState({ selectedGagId: gag.id });
}

/** The name being written to disk. Leaving the name field with a click on a button saves and acts at once. */
let savingName: Promise<unknown> | null = null;

/** Runs `act` once that name is written; right away when none is being written. */
function onceNamed(act: () => void) {
  if (savingName) void savingName.then(act);
  else act();
}

/** `gag` of `recording` as last read, such as with the name saved a moment ago; as it was given while another recording is open. */
function gagNow(recording: string, gag: Gag): Gag {
  const { id, state } = useHighlights.getState();
  return (id === recording && state.kind === "ready" && state.listing.gags.find((g) => g.id === gag.id)) || gag;
}

/** Opens the name field of `gag`, once a name just typed there is saved and so stands in it. */
export function nameGag(gag: Gag) {
  onceNamed(() => useHighlights.setState({ namingGagId: gag.id }));
}

/**
 * Closes the name field of `gag` and saves `title` (trimmed; a blank one changes nothing), or drops
 * it with null. Does nothing once the field is closed, so `Enter` and the field going away save once.
 */
export async function endGagNaming(gag: Gag, title: string | null) {
  const { id: recording, namingGagId } = useHighlights.getState();
  if (namingGagId !== gag.id) return;
  useHighlights.setState({ namingGagId: null });
  const trimmed = title?.trim();
  if (!recording || !trimmed || trimmed === gag.title) return;
  const saving = decide(recording, commands.renameGag(recording, gag.id, trimmed), saysNot(`rename “${gag.title}”`));
  savingName = saving;
  await saving;
  if (savingName === saving) savingName = null;
}

/** Starts a running gag with `record`, which is in none, as its only member and name, and opens its name field. */
export async function startGag(record: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  await savingName;
  const gag = await decide(recording, commands.startGag(recording, record.id), saysNot(`start a running gag with “${record.title}”`));
  if (!gag || useHighlights.getState().id !== recording) return;
  selectGag(gag);
  nameGag(gag);
}

/** Takes `record` out of `gag`; the record itself stays as it is. */
export async function takeOutOfGag(clicked: Gag, record: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  await savingName;
  const gag = gagNow(recording, clicked);
  await decide(recording, commands.removeGagMember(recording, gag.id, record.id), saysNot(`take “${record.title}” out of “${gag.title}”`));
}

/** Adds `record`, which is in no running gag, to `gag`. */
export async function addToGag(clicked: Gag, record: HighlightRecord) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  await savingName;
  const gag = gagNow(recording, clicked);
  await decide(recording, commands.addGagMember(recording, gag.id, record.id), saysNot(`add “${record.title}” to “${gag.title}”`));
}

/**
 * Ignores the members of `gag` that are still pending, and offers Undo, which makes them pending
 * again. If the selected suggestion was one of them, goes on to the next pending one.
 */
export async function ignoreRestOfGag(clicked: Gag) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  await savingName;
  const gag = gagNow(recording, clicked);
  const before = idsAsListed();
  const ignored = await decide(recording, commands.ignoreRestOfGag(recording, videoStart(recording), gag.id), saysNot(`ignore the rest of “${gag.title}”`));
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
          for (const r of ignored) await decide(recording, commands.restoreHighlight(recording, videoStart(recording), r.id, null), saysNot(`bring “${r.title}” back`));
        })(),
    },
  ]);
  for (const r of ignored) forgetEdits(recording, r.id);
  const selected = selectedRecord();
  if (selected && ignored.some((r) => r.id === selected.id)) moveOn(recording, selected.id, before);
}

/** Deletes the gag `clicked`, only the grouping: its members stay as they are. Undo puts it back as it was. */
export async function deleteGag(clicked: Gag) {
  const { id: recording } = useHighlights.getState();
  if (!recording) return;
  await savingName;
  const gag = gagNow(recording, clicked);
  let failed = false;
  await decide(recording, commands.deleteGag(recording, gag.id), (e) => {
    failed = true;
    saysNot(`delete the running gag “${gag.title}”`)(e);
  });
  if (failed) return;
  if (useHighlights.getState().selectedGagId === gag.id) useHighlights.setState({ selectedGagId: null });
  toast.success(`Deleted running gag “${gag.title}”`, [
    { label: "Undo", run: () => void decide(recording, commands.restoreGag(recording, gag), saysNot(`bring the running gag “${gag.title}” back`)) },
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
 * new video or link; a failure stays as a failed job, with Retry.
 */
function runGagJob(recording: string, gag: Gag, make: boolean, upload: HighlightUpload | null) {
  if (gagJobOf(useHighlights.getState().gagJobs, recording, gag.id)) return;
  const jobId = crypto.randomUUID();
  const phase = make ? "making" : "uploading";
  forgetFailed((j) => j.kind === "gag" && j.recording === recording && j.gagId === gag.id);
  useHighlights.setState((s) => ({ gagJobs: [...s.gagJobs, { recording, gagId: gag.id, jobId, title: gag.title, phase, fraction: 0 }] }));
  const change = (patch: Partial<GagJob>) =>
    useHighlights.setState((s) => ({ gagJobs: s.gagJobs.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j)) }));
  void fireshareJob(runJob(
    (events) => commands.publishGagVideo(recording, gag.id, make, upload, jobId, events),
    make ? "export" : "upload",
    (e) => change({ phase: e.phase === "export" ? "making" : "uploading", fraction: e.fraction }),
  )).then(async (end) => {
    // Removes only the entry this job added.
    useHighlights.setState((s) => ({ gagJobs: s.gagJobs.filter((j) => j.jobId !== jobId) }));
    await refresh(recording);
    if (end.kind === "failed") {
      jobFailed({ kind: "gag", jobId, recording, gagId: gag.id, title: gag.title, make, upload }, end);
    } else if (end.kind === "done" && end.upload) void refreshReviewStates();
  });
}

/** "Make video": joins the clips of `gag`'s kept members, in time order, into its video, replacing an earlier one. */
export function makeGagVideo(gag: Gag) {
  const { id: recording } = useHighlights.getState();
  if (recording) onceNamed(() => runGagJob(recording, gagNow(recording, gag), true, null));
}

/**
 * "Upload" on a gag header: sends the video `gag` has to Fireshare with the Fireshare game
 * remembered for `gameName` (the recording's game). Does nothing when Fireshare isn't connected.
 */
export function uploadGagVideo(gag: Gag, gameName: string) {
  const { id: recording } = useHighlights.getState();
  if (!recording || !isConfigured(useFireshare.getState().config)) return;
  onceNamed(() => runGagJob(recording, gagNow(recording, gag), false, { steamGame: gameName, game: null }));
}
