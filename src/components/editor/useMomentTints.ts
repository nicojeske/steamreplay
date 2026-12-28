import { useMemo } from "react";
import type { Spike } from "../../bindings";
import { coloured, momentTints } from "../../lib/momentMarks";
import type { ClippedMoments } from "../../state/clippedMoments";
import { useView } from "../../state/view";

/**
 * Which moments the timeline colours while `spanS` seconds are in sight, and their pink stretches: the
 * same in the Moments row and in the Track lanes.
 */
export function useMomentTints(spikes: Spike[], clipped: ClippedMoments, finding: boolean, spanS: number) {
  const selected = useView((s) => s.selectedSpike);
  const shown = useMemo(() => coloured(spikes.length, { finding, spanS, selected }), [spikes, finding, spanS, selected]);
  const tints = useMemo(() => momentTints(spikes, shown, { clipped, selected }), [spikes, clipped, shown, selected]);
  return { selected, shown, tints };
}
