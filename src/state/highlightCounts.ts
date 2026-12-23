import { create } from "zustand";
import { commands, type StatusCounts } from "../bindings";
import { unwrap } from "../lib/ipc";

/** The status counts of the recordings that have suggestions, by recording id, for the library. */
export const useHighlightCounts = create<{ counts: Readonly<Record<string, StatusCounts>> }>(() => ({ counts: {} }));

/** The latest read asked for each recording; an answer overtaken by a newer one is dropped. */
const latest = new Map<string, number>();
let readSeq = 0;

/** Reads the counts of the recordings `ids`. A failed read keeps what is shown. */
export async function loadHighlightCounts(ids: string[]): Promise<void> {
  const seq = ++readSeq;
  for (const id of ids) latest.set(id, seq);
  try {
    const read = await unwrap(commands.getHighlightCounts(ids));
    useHighlightCounts.setState((s) => {
      const counts = { ...s.counts };
      for (const id of ids) {
        if (latest.get(id) !== seq) continue;
        const now = read[id];
        if (now) counts[id] = now;
        else delete counts[id];
      }
      return { counts };
    });
  } catch (e) {
    console.warn("highlight counts", e);
  }
}
