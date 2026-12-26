import { create } from "zustand";
import type { Word } from "../../lib/correctionModel";

/**
 * The clip's words with the times shown while an edge is dragged on the tracks, one word's or that of a
 * stretched selection; `null` while none is. The doc has the new times only after the drop. `SpeakerTracks`
 * sets it; whoever follows the drag reads `useShownWords((s) => s.words) ?? words`.
 */
export const useShownWords = create<{ words: readonly Word[] | null }>(() => ({ words: null }));
