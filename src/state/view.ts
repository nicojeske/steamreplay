import { create } from "zustand";
import { NO_STEPS, type Steps } from "../lib/cuts";
import { clampView as clampLaneView, fitView, followView, revealView, zoomAround, type LaneView } from "../lib/laneGeometry";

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
  /** The end of a half-made cut marked so far; the other one will be the playhead. Null while no cut is being made. */
  cutFromS: number | null;
  /** While playing, wrap from the out point back to the in point. */
  loop: boolean;
  /**
   * Gaps that playback jumps over, in time order: between the segments of the suggestion just
   * selected, cut or played as the selection. Any other seek clears them.
   */
  skips: readonly Gap[];
  /** Bumped when the settings dialog closes; panels reload what it may have changed. */
  settingsSeq: number;
  /** Bumped after the caches were cleared; the open session analyses again. */
  cacheSeq: number;
  /** Shows the whole session and puts the playhead at 0. */
  reset: (durationS: number) => void;
  /** Corrects the duration (the analysis knows it exactly) and keeps the playhead, view and selection. */
  setDuration: (durationS: number) => void;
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
  /** Sets the in point; the out point defaults to the end of the session. Swaps if needed. */
  setIn: (t: number) => void;
  /** Sets the out point; the in point defaults to 0. Swaps if needed. */
  setOut: (t: number) => void;
  /** Selects a whole new range, without `cuts` unless they come with it, which cancels a half-made cut. */
  setSelection: (a: number, b: number, cuts?: readonly Gap[]) => void;
  /** Makes the selection what a cut, an undo or a redo made of it, with the `steps` after that. */
  editSelection: (selection: CutSelection, steps: Steps<CutSelection>) => void;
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
  cutFromS: null,
  loop: false,
  skips: [],
  settingsSeq: 0,
  cacheSeq: 0,
  reset: (durationS) =>
    set((st) => ({
      durationS,
      playheadS: 0,
      viewStartS: 0,
      viewEndS: durationS,
      selectedSpike: null,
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
      const whole = st.viewStartS <= 0 && st.viewEndS >= st.durationS - 1e-6;
      const [viewStartS, viewEndS] = whole ? [0, durationS] : clampView(st.viewStartS, st.viewEndS, durationS);
      const sel = st.inS !== null && st.outS !== null ? selection(st.inS, st.outS, durationS) : {};
      return { durationS, viewStartS, viewEndS, playheadS: clampTime(st.playheadS, durationS), ...sel };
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
  setIn: (t) => set((st) => selection(t, st.outS ?? st.durationS, st.durationS)),
  setOut: (t) => set((st) => selection(st.inS ?? 0, t, st.durationS)),
  setSelection: (a, b, cuts = []) =>
    set((st) => ({
      ...selection(a, b, st.durationS),
      cuts,
      cutSteps: NO_STEPS,
      selectionSeq: st.selectionSeq + 1,
      cutFromS: null,
    })),
  editSelection: ({ inS, outS, cuts }, cutSteps) => set({ inS, outS, cuts, cutSteps, cutFromS: null }),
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
  const { playheadS, durationS } = useView.getState();
  const v = current();
  const anchor = playheadS >= v.start && playheadS <= v.end ? playheadS : (v.start + v.end) / 2;
  show(zoomAround(v, factor, anchor, limits(durationS)));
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
