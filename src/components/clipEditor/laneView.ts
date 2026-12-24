import { create } from "zustand";
import { fitView, followView, limitsFor, panBy, revealView, zoomAround, type LaneView } from "../../lib/laneGeometry";

/**
 * The view of the clip editor's tracks: which stretch of the Clip they show, on lanes `width` px wide. Its own
 * store, apart from the recording editor's `useView`. One clip editor at a time.
 *
 * While `follow` is on, playback pages the view along. A manual pan, zoom or scroll turns it off
 * until the next play or seek; a seek brings its target into view.
 */
export const useClipLaneView = create<LaneView & { duration: number; width: number; follow: boolean }>(() => ({
  start: 0,
  end: 0,
  duration: 0,
  width: 0,
  follow: true,
}));

const get = () => useClipLaneView.getState();
const limits = () => limitsFor(get().duration, get().width);
const current = (): LaneView => ({ start: get().start, end: get().end });

function show(next: LaneView, manual = false) {
  useClipLaneView.setState({ start: next.start, end: next.end, ...(manual && { follow: false }) });
}

/** A new Clip: the whole of it, following. */
export function resetLane() {
  useClipLaneView.setState({ start: 0, end: 0, duration: 0, width: 0, follow: true });
}

/** The Clip's duration or the track's width changed. A view of the whole Clip stays one. */
export function setLaneSize(duration: number, width: number) {
  const { start, end, duration: before } = get();
  const whole = start <= 0 && end >= before - 1e-6;
  useClipLaneView.setState({ duration, width });
  show(whole ? fitView(limits()) : panBy(current(), 0, limits()));
}

/** The wheel: scales the span by `factor` (< 1 zooms in) with `anchor` staying under the pointer. */
export function zoomLaneAround(factor: number, anchor: number) {
  show(zoomAround(current(), factor, anchor, limits()), true);
}

/** The toolbar and keys: zooms around the playhead when it is visible, else around the centre. */
export function zoomLaneBy(factor: number, playhead: number) {
  const v = current();
  zoomLaneAround(factor, playhead >= v.start && playhead <= v.end ? playhead : (v.start + v.end) / 2);
}

export function fitLane() {
  show(fitView(limits()), true);
}

export function panLane(seconds: number) {
  show(panBy(current(), seconds, limits()), true);
}

/** The strip of the whole clip was dragged: the view starts at `start` now. */
export function scrollLaneTo(start: number) {
  const v = current();
  show(panBy(v, start - v.start, limits()), true);
}

export function setLaneFollow(follow: boolean) {
  useClipLaneView.setState({ follow });
}

/** Playback started: following resumes. */
export function lanePlaying() {
  setLaneFollow(true);
}

/** The playhead moved to `t` while playing: pages the view along when following. */
export function laneFollowTick(t: number) {
  if (!get().follow) return;
  const v = current();
  const next = followView(v, t, limits());
  if (next !== v) show(next);
}

/** Brings `t` into view, whether following or not. */
export function revealInLane(t: number) {
  const v = current();
  const next = revealView(v, t, limits());
  if (next !== v) show(next);
}

/** A seek to `t`: following resumes and `t` comes into view. */
export function laneSeek(t: number) {
  setLaneFollow(true);
  revealInLane(t);
}
