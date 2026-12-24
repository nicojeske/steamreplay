import { create } from "zustand";

/** The pointer over the timeline, in window px, the time under it, and what the thing there says of itself. */
export type TimelineHover = { x: number; y: number; t: number; tip: string | null };

/** Apart from the timeline's own state, so that a moving pointer renders only the card. */
export const useTimelineHover = create<{ hover: TimelineHover | null }>(() => ({ hover: null }));

export const setTimelineHover = (hover: TimelineHover | null) => {
  if (hover !== null || useTimelineHover.getState().hover !== null) useTimelineHover.setState({ hover });
};
