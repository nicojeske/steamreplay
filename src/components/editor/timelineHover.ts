import { useEffect } from "react";
import { create } from "zustand";

/** The pointer over the timeline, in window px, the time under it, and what the thing there says of itself. */
export type TimelineHover = { x: number; y: number; t: number; tip: string | null };

/** Apart from the timeline's own state, so that a moving pointer renders only the card. */
export const useTimelineHover = create<{ hover: TimelineHover | null; covered: boolean }>(() => ({ hover: null, covered: false }));

export const setTimelineHover = (hover: TimelineHover | null) => {
  if (hover !== null || useTimelineHover.getState().hover !== null) useTimelineHover.setState({ hover });
};

/** While `open`, a popover stands over the timeline, and the hover card stays away. */
export function useCoversHover(open: boolean) {
  useEffect(() => {
    if (!open) return;
    useTimelineHover.setState({ covered: true });
    return () => useTimelineHover.setState({ covered: false });
  }, [open]);
}
