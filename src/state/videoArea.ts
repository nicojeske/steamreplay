import { create } from "zustand";

/** The area of the video on screen (the recording's or the Clip's), which the toasts sit over. */
export const useVideoArea = create<{ el: HTMLElement | null }>(() => ({ el: null }));

/** The `ref` of a video's area. */
export function videoAreaRef(el: HTMLElement | null) {
  useVideoArea.setState({ el });
  return () => useVideoArea.setState((s) => (s.el === el ? { el: null } : s));
}
