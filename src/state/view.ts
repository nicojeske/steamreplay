import { create } from "zustand";
import { NO_STEPS, type Steps } from "../lib/cuts";
import { moved } from "./videoStart";
import { clampView as clampLaneView, fitView, followView, itemInTime, revealView, zoomAround, type LaneView } from "../lib/laneGeometry";

/** Smallest visible span when zooming in. */
export const MIN_SPAN_S = 2;

/** A stretch of the recording that playback jumps over, from `fromS` to `toS`. */
export type Gap = { fromS: number; toS: number };

/** An in/out selection and the stretches cut out of it, in time order. A cut can also lie outside, where an end moved over it. */
export type CutSelection = { inS: number; outS: number; cuts: readonly Gap[] };

type ViewState = {
  durationS: number;
  playheadS: number;
  viewStartS: number;
  viewEndS: number;
  /** Index into the spike list (rank − 1). */
  selectedSpike: number | null;
  /**
   * Null once the dev went on from the selected moment to a marker or a suggestion. Else the
   * `seekSeq` after going to it, so an unchanged one means playback still runs on from its start;
   * -1 when the moment was only selected, not played.
   */
  momentSeek: number | null;
  /** The preview video is playing. */
  playing: boolean;
  /** While playing, the timeline pages along with the playhead. Panning turns it off. */
  follow: boolean;
  /** Bumped by `seek`; the player jumps to `seekTarget` when it changes. */
  seekSeq: number;
  seekTarget: number;
  /** Bumped by `requestPlay`; the player starts playing when it changes. */
  playSeq: number;
  /** In/out selection for export, in video time. Both set or both null. */
  inS: number | null;
  outS: number | null;
  /**
   * The stretches cut out of the selection. What it exports is `selectionSegments` in `cutting.ts`:
   * a suggestion that owns the selection has its own segments.
   */
  cuts: readonly Gap[];
  /** The cuts of this selection that Undo and Redo go through; those of a suggestion are kept with it. */
  cutSteps: Steps<CutSelection>;
  /**
   * Bumped when the selection is replaced as a whole, cleared or goes with the recording, not when
   * one end moves. A suggestion owns the selection only as long as this stays (`highlights.ts`).
   */
  selectionSeq: number;
  /**
   * Bumped by every in and out point set, and when an end is grabbed to drag it: what changes the
   * selection until the next bump is one trim, which is one step for Undo on a suggestion (`highlights.ts`).
   */
  trimSeq: number;
  /** The end of a half-made cut marked so far; the other one will be the playhead. Null while no cut is being made. */
  cutFromS: number | null;
  /** While playing, wrap from the out point back to the in point. */
  loop: boolean;
  /**
   * Gaps that playback jumps over, in time order: between the segments of the suggestion just
   * selected, cut or played as the selection. Any other seek clears them.
   */
  skips: readonly Gap[];
  /** Bumped by `moveTimes`: the times changed, not what they are of. */
  movedSeq: number;
  /** Bumped when the settings dialog closes; panels reload what it may have changed. */
  settingsSeq: number;
  /** Bumped after the caches were cleared; the open session analyses again. */
  cacheSeq: number;
  /** Shows the whole session and puts the playhead at 0. */
  reset: (durationS: number) => void;
  /** Corrects the duration (the analysis knows it exactly) and keeps the playhead, view and selection. */
  setDuration: (durationS: number) => void;
  /**
   * The oldest footage was trimmed (or the recording's start is known better): everything here moves
   * by `byS`, to where its footage is now. What is of footage that is gone goes, an end in it stops at 0.
   */
  moveTimes: (byS: number, durationS: number) => void;
  /** Moves the playhead without moving the video (used by the video itself). */
  setPlayhead: (t: number) => void;
  /** The user wants to go to `t`: moves the playhead and the video, and clears the gaps to skip. */
  seek: (t: number) => void;
  setSkips: (skips: readonly Gap[]) => void;
  /**
   * Playback ran from `prevT` to `t`: when that ran into a gap to skip, jumps to its end (keeping
   * the gaps after it) and returns true.
   */
  skipGap: (prevT: number, t: number) => boolean;
  /** Sets the visible range, clamped to the session and to at least `MIN_SPAN_S`. */
  setView: (startS: number, endS: number) => void;
  selectSpike: (index: number | null) => void;
  setPlaying: (playing: boolean) => void;
  setFollow: (follow: boolean) => void;
  requestPlay: () => void;
  /**
   * Sets the in point; the out point defaults to the end of the session. Past the out point, it
   * starts a new selection to the end, without cuts.
   */
  setIn: (t: number) => void;
  /**
   * Sets the out point; the in point defaults to 0. Before the in point, it starts a new
   * selection from 0, without cuts.
   */
  setOut: (t: number) => void;
  /** Selects a whole new range, without `cuts` unless they come with it, which cancels a half-made cut. */
  setSelection: (a: number, b: number, cuts?: readonly Gap[]) => void;
  /** Makes the selection what a cut, an undo or a redo made of it, with the `steps` after that. */
  editSelection: (selection: CutSelection, steps: Steps<CutSelection>) => void;
  /** An end of the selection was grabbed: however far `dragSelection` moves it from now on is one trim. */
  grabEnd: () => void;
  /** Moves one end of the selection to `t` (either side of the fixed end `anchorS`), as by dragging it. */
  dragSelection: (anchorS: number, t: number) => void;
  /** Its cuts go with it, also a half-made one. */
  clearSelection: () => void;
  setCutFrom: (t: number | null) => void;
  setLoop: (loop: boolean) => void;
  bumpSettings: () => void;
  bumpCache: () => void;
};

const limits = (duration: number) => ({ duration, minSpan: MIN_SPAN_S });

function clampView(start: number, end: number, duration: number): [number, number] {
  const v = clampLaneView({ start, end }, limits(duration));
  return [v.start, v.end];
}

/** Whether all of the recording is in view, but for what following the playhead rounds. */
const showsAll = (st: { viewStartS: number; viewEndS: number; durationS: number }) => st.viewStartS <= 1e-6 && st.viewEndS >= st.durationS - 1e-6;

/** The current view, for the lane-geometry functions. */
function current(): LaneView {
  const { viewStartS, viewEndS } = useView.getState();
  return { start: viewStartS, end: viewEndS };
}

function show(v: LaneView) {
  useView.getState().setView(v.start, v.end);
}

const clampTime = (t: number, duration: number) => Math.min(Math.max(t, 0), duration);

/** What a seek to `t` changes. */
function seekTo(t: number, st: ViewState) {
  const target = clampTime(t, st.durationS);
  return { playheadS: target, seekTarget: target, seekSeq: st.seekSeq + 1, follow: true };
}

export const useView = create<ViewState>((set, get) => ({
  durationS: 0,
  playheadS: 0,
  viewStartS: 0,
  viewEndS: 0,
  selectedSpike: null,
  momentSeek: null,
  playing: false,
  follow: true,
  seekSeq: 0,
  seekTarget: 0,
  playSeq: 0,
  inS: null,
  outS: null,
  cuts: [],
  cutSteps: NO_STEPS,
  selectionSeq: 0,
  trimSeq: 0,
  cutFromS: null,
  loop: false,
  skips: [],
  movedSeq: 0,
  settingsSeq: 0,
  cacheSeq: 0,
  reset: (durationS) =>
    set((st) => ({
      durationS,
      playheadS: 0,
      viewStartS: 0,
      viewEndS: durationS,
      selectedSpike: null,
      momentSeek: null,
      playing: false,
      follow: true,
      inS: null,
      outS: null,
      cuts: [],
      cutSteps: NO_STEPS,
      selectionSeq: st.selectionSeq + 1,
      cutFromS: null,
      loop: false,
      skips: [],
    })),
  setDuration: (durationS) =>
    set((st) => {
      const whole = showsAll(st);
      const [viewStartS, viewEndS] = whole ? [0, durationS] : clampView(st.viewStartS, st.viewEndS, durationS);
      const sel = st.inS !== null && st.outS !== null ? selection(st.inS, st.outS, durationS) : {};
      return { durationS, viewStartS, viewEndS, playheadS: clampTime(st.playheadS, durationS), ...sel };
    }),
  moveTimes: (byS, durationS) =>
    set((st) => {
      const at = (t: number) => clampTime(moved(t, byS), durationS);
      const whole = showsAll(st);
      const [viewStartS, viewEndS] = whole ? [0, durationS] : clampView(st.viewStartS + byS, st.viewEndS + byS, durationS);
      const sel = st.inS !== null && st.outS !== null ? movedSelection({ inS: st.inS, outS: st.outS, cuts: st.cuts }, byS, durationS) : null;
      const steps = (all: readonly CutSelection[]) => all.flatMap((s) => movedSelection(s, byS, durationS) ?? []);
      return {
        durationS,
        viewStartS,
        viewEndS,
        playheadS: at(st.playheadS),
        seekTarget: at(st.seekTarget),
        // An index into the moments of before.
        selectedSpike: null,
        momentSeek: null,
        ...(sel ?? { inS: null, outS: null, cuts: [] }),
        cutSteps: sel ? { past: steps(st.cutSteps.past), future: steps(st.cutSteps.future) } : NO_STEPS,
        selectionSeq: st.inS !== null && !sel ? st.selectionSeq + 1 : st.selectionSeq,
        cutFromS: sel && st.cutFromS !== null && st.cutFromS + byS >= 0 ? at(st.cutFromS) : null,
        skips: movedGaps(st.skips, byS),
        movedSeq: st.movedSeq + 1,
      };
    }),
  setPlayhead: (t) => set((st) => ({ playheadS: clampTime(t, st.durationS) })),
  seek: (t) => set((st) => ({ ...seekTo(t, st), skips: [] })),
  setSkips: (skips) => set({ skips }),
  skipGap: (prevT, t) => {
    const st = get();
    // Playback crossed the gap's start (not a seek that jumped past it).
    const gap = st.skips.find((g) => prevT < g.fromS && t >= g.fromS && t < g.toS && t - prevT < 1);
    if (!gap) return false;
    set({ ...seekTo(gap.toS, st), skips: st.skips.filter((g) => g.fromS >= gap.toS) });
    return true;
  },
  setView: (startS, endS) =>
    set((st) => {
      const [viewStartS, viewEndS] = clampView(startS, endS, st.durationS);
      return { viewStartS, viewEndS };
    }),
  selectSpike: (selectedSpike) => set({ selectedSpike }),
  setPlaying: (playing) => set(playing ? { playing, follow: true } : { playing }),
  setFollow: (follow) => set({ follow }),
  requestPlay: () => set((st) => ({ playSeq: st.playSeq + 1 })),
  setIn: (t) =>
    set((st) => ({
      trimSeq: st.trimSeq + 1,
      ...(st.outS !== null && clampTime(t, st.durationS) > st.outS
        ? newSelection(st, t, st.durationS)
        : selection(t, st.outS ?? st.durationS, st.durationS)),
    })),
  setOut: (t) =>
    set((st) => ({
      trimSeq: st.trimSeq + 1,
      ...(st.inS !== null && clampTime(t, st.durationS) < st.inS ? newSelection(st, 0, t) : selection(st.inS ?? 0, t, st.durationS)),
    })),
  setSelection: (a, b, cuts) => set((st) => newSelection(st, a, b, cuts)),
  editSelection: ({ inS, outS, cuts }, cutSteps) => set({ inS, outS, cuts, cutSteps, cutFromS: null }),
  grabEnd: () => set((st) => ({ trimSeq: st.trimSeq + 1 })),
  dragSelection: (anchorS, t) => set((st) => selection(anchorS, t, st.durationS)),
  clearSelection: () =>
    set((st) => ({ inS: null, outS: null, cuts: [], cutSteps: NO_STEPS, cutFromS: null, selectionSeq: st.selectionSeq + 1 })),
  setCutFrom: (cutFromS) => set({ cutFromS }),
  setLoop: (loop) => set({ loop }),
  bumpSettings: () => set((st) => ({ settingsSeq: st.settingsSeq + 1 })),
  bumpCache: () => set((st) => ({ cacheSeq: st.cacheSeq + 1 })),
}));

function selection(a: number, b: number, duration: number) {
  const [x, y] = [clampTime(a, duration), clampTime(b, duration)];
  return { inS: Math.min(x, y), outS: Math.max(x, y) };
}

/** `gaps` moved by `byS`, without those whose footage is gone. */
const movedGaps = (gaps: readonly Gap[], byS: number) =>
  gaps.map((g) => ({ fromS: moved(g.fromS, byS), toS: moved(g.toS, byS) })).filter((g) => g.toS > 0);

/** `sel` moved by `byS` as far as its footage is there; null when it is all gone. */
function movedSelection({ inS, outS, cuts }: CutSelection, byS: number, duration: number): CutSelection | null {
  const [start, end] = [moved(inS, byS), moved(outS, byS)];
  const left = movedGaps(cuts, byS);
  // A start that is gone, where a cut now is at 0: what is left begins after it.
  const from = start < 0 && left.length > 0 && left[0].fromS <= 0 ? left[0].toS : start;
  return end <= 0 || from >= end ? null : { ...selection(from, end, duration), cuts: left.filter((g) => g.toS > from) };
}

/** What replacing the selection as a whole with the one from `a` to `b` changes. */
function newSelection(st: ViewState, a: number, b: number, cuts: readonly Gap[] = []) {
  return { ...selection(a, b, st.durationS), cuts, cutSteps: NO_STEPS, selectionSeq: st.selectionSeq + 1, cutFromS: null };
}

/** Pans to `t` when it is out of sight and plays from there. */
export function playFrom(t: number) {
  const view = useView.getState();
  view.seek(t);
  reveal(t);
  view.requestPlay();
}

/**
 * Makes moment `index` the selected one. Unless it is the one the dev is at already, the
 * selection goes, cuts included, so it is never the one of a place left behind.
 */
export function selectMoment(index: number) {
  const { selectedSpike, momentSeek, clearSelection } = useView.getState();
  if (index === selectedSpike && momentSeek !== null) return;
  clearSelection();
  useView.setState({ selectedSpike: index, momentSeek: -1 });
}

/** Selects moment `index`, which starts at `startS`, and plays it. */
export function goToMoment(index: number, startS: number) {
  selectMoment(index);
  playFrom(startS);
  useView.setState({ momentSeek: useView.getState().seekSeq });
}

/** The dev went on from the selected moment: going to it again is going to another one. */
export function leaveMoment() {
  useView.setState({ momentSeek: null });
}

/** Goes to a Steam marker at `t` and plays from there, clearing the selection. */
export function goToMarker(t: number) {
  useView.getState().clearSelection();
  leaveMoment();
  playFrom(t);
}

/**
 * The index of the next (`1`) or previous (`-1`) of `moments` in time from the playhead; -1 when
 * there is none. While playback still runs on from the selected moment, that one doesn't count.
 */
export function momentInTime(moments: readonly { startS: number }[], dir: 1 | -1): number {
  const { playheadS, selectedSpike, momentSeek, seekSeq } = useView.getState();
  return itemInTime(moments.map((m) => m.startS), dir, playheadS, momentSeek === seekSeq ? selectedSpike : null);
}

/** Shows `[start, end]` with a margin of 15 % on each side. */
export function zoomToRange(startS: number, endS: number) {
  const margin = (endS - startS) * 0.15;
  useView.getState().setView(startS - margin, endS + margin);
}

/** In follow mode, pages the view so the playhead stays visible (it moves to 10 % from the left). */
export function followPlayhead() {
  const { follow, playheadS, durationS } = useView.getState();
  if (!follow) return;
  const v = current();
  const next = followView(v, playheadS, limits(durationS));
  if (next !== v) show(next);
}

/** Zooms by `factor` (< 1 zooms in) around the playhead, or the centre when the playhead is not visible. */
export function zoomBy(factor: number) {
  const { playheadS } = useView.getState();
  const v = current();
  zoomAt(factor, playheadS >= v.start && playheadS <= v.end ? playheadS : (v.start + v.end) / 2);
}

/** Zooms by `factor` (< 1 zooms in) with `anchor` staying at the same place: the wheel. */
export function zoomAt(factor: number, anchor: number) {
  show(zoomAround(current(), factor, anchor, limits(useView.getState().durationS)));
}

/** Shows the whole session. */
export function zoomFit() {
  show(fitView(limits(useView.getState().durationS)));
}

/** Pans so `t` is visible (centred), keeping the zoom. */
export function reveal(t: number) {
  const v = current();
  const next = revealView(v, t, limits(useView.getState().durationS));
  if (next !== v) show(next);
}
