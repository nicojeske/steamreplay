import { create } from "zustand";
import type { ExportModeKind } from "../bindings";

/** Smallest visible span when zooming in. */
export const MIN_SPAN_S = 2;

/** A stretch of the recording that playback jumps over, from `fromS` to `toS`. */
export type Gap = { fromS: number; toS: number };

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
  /** While playing, wrap from the out point back to the in point. */
  loop: boolean;
  /**
   * Gaps that playback jumps over, in time order: between the segments of the suggestion just
   * selected. Any other seek clears them.
   */
  skips: readonly Gap[];
  /** Fast cuts at chunk boundaries (the timeline draws them), Precise on the exact frames. Kept across sessions. */
  exportMode: ExportModeKind;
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
  setSelection: (a: number, b: number) => void;
  clearSelection: () => void;
  setLoop: (loop: boolean) => void;
  setExportMode: (mode: ExportModeKind) => void;
  bumpSettings: () => void;
  bumpCache: () => void;
};

function clampView(start: number, end: number, duration: number): [number, number] {
  const span = Math.min(Math.max(end - start, MIN_SPAN_S), Math.max(duration, MIN_SPAN_S));
  let s = start;
  if (s + span > duration) s = duration - span;
  if (s < 0) s = 0;
  return [s, s + span];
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
  loop: false,
  skips: [],
  exportMode: "fast",
  settingsSeq: 0,
  cacheSeq: 0,
  reset: (durationS) =>
    set({
      durationS,
      playheadS: 0,
      viewStartS: 0,
      viewEndS: durationS,
      selectedSpike: null,
      playing: false,
      follow: true,
      inS: null,
      outS: null,
      loop: false,
      skips: [],
    }),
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
  setSelection: (a, b) => set((st) => selection(a, b, st.durationS)),
  clearSelection: () => set({ inS: null, outS: null }),
  setLoop: (loop) => set({ loop }),
  setExportMode: (exportMode) => set({ exportMode }),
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
  const { follow, playheadS, viewStartS, viewEndS, setView } = useView.getState();
  if (!follow) return;
  const span = viewEndS - viewStartS;
  if (playheadS < viewStartS || playheadS > viewStartS + span * 0.9) {
    const start = playheadS - span * 0.1;
    setView(start, start + span);
  }
}

/** Zooms by `factor` (< 1 zooms in) around the playhead, or the centre when the playhead is not visible. */
export function zoomBy(factor: number) {
  const { viewStartS, viewEndS, playheadS, setView } = useView.getState();
  const span = viewEndS - viewStartS;
  const anchor = playheadS >= viewStartS && playheadS <= viewEndS ? playheadS : viewStartS + span / 2;
  const rel = (anchor - viewStartS) / span;
  const newSpan = span * factor;
  const start = anchor - rel * newSpan;
  setView(start, start + newSpan);
}

/** Shows the whole session. */
export function zoomFit() {
  const { durationS, setView } = useView.getState();
  setView(0, durationS);
}

/** Pans so `t` is visible (centred), keeping the zoom. */
export function reveal(t: number) {
  const { viewStartS, viewEndS, setView } = useView.getState();
  if (t >= viewStartS && t <= viewEndS) return;
  const half = (viewEndS - viewStartS) / 2;
  setView(t - half, t + half);
}

/** Plays the selection from its in point, looping. */
export function playSelection() {
  const view = useView.getState();
  if (view.inS === null) return;
  view.setLoop(true);
  view.seek(view.inS);
  view.requestPlay();
}
