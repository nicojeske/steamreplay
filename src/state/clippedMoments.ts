import { useMemo } from "react";
import type { Spike } from "../bindings";
import { clippedBy, recordingClips } from "../lib/clipped";
import { useExportedClips } from "./exportedClips";
import { useExports } from "./exports";
import { useHighlights } from "./highlights";

/** By moment, in the order of `spikes`: the names of its clips when it is clipped, else `null`. */
export type ClippedMoments = readonly (readonly string[] | null)[];

/**
 * Which moments of the open recording `id` are clipped. Follows its highlights, approvals, exports
 * and `spikes`, and stays the same array while no mark changes: the progress of a job is no change.
 */
export function useClippedMoments(id: string, spikes: readonly Spike[]): ClippedMoments {
  const listing = useHighlights((s) => (s.id === id && s.state.kind === "ready" ? s.state.listing : null));
  const approvals = useHighlights((s) => s.inFlight);
  const logged = useExportedClips((s) => (s.id === id ? s.clips : null));
  const jobs = useExports((s) => s.jobs);
  const marks = useMemo(() => {
    const clips = recordingClips(id, { records: listing?.records ?? [], approvals, logged: logged ?? [], jobs });
    return JSON.stringify(spikes.map((s) => clippedBy([s], clips)));
  }, [id, spikes, listing, approvals, logged, jobs]);
  return useMemo(() => JSON.parse(marks) as ClippedMoments, [marks]);
}
