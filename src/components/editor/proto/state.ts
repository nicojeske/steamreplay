// PROTOTYPE (#140), throwaway. Which variant is on, and the made-up analysis and exports of the hour-long recording.
import { create } from "zustand";
import type { ExportedClip_Serialize as ExportedClip } from "../../../bindings";
import type { LaneMark } from "../../../lib/exportMarks";
import { useUi } from "../../../state/ui";
import type { Analysis } from "../useAnalysis";
import { HOUR_EXPORTS, HOUR_S, fakeMoments } from "./fakeData";

export type VariantKey = "D" | "E" | "A" | "B" | "C" | "today";
export const VARIANTS: { key: VariantKey; name: string; height: number }[] = [
  { key: "D", name: "Your mix of A and B", height: 254 },
  { key: "E", name: "D, taller = more rows", height: 330 },
  { key: "A", name: "One track per thing", height: 262 },
  { key: "B", name: "Titles always readable", height: 300 },
  { key: "C", name: "Tracks by status", height: 290 },
  { key: "today", name: "Today's timeline", height: 270 },
];

const fromUrl = new URLSearchParams(location.search).get("variant") as VariantKey | null;

type Proto = { variant: VariantKey; finding: boolean; progress: number };
export const useProto = create<Proto>(() => ({
  variant: VARIANTS.some((v) => v.key === fromUrl) ? fromUrl! : "E",
  finding: false,
  progress: 0.4,
}));

export function setVariant(key: VariantKey) {
  history.replaceState(null, "", `?variant=${key}`);
  useProto.setState({ variant: key });
  useUi.getState().set({ timelineHeight: VARIANTS.find((v) => v.key === key)!.height });
}

setInterval(() => useProto.setState((s) => ({ progress: s.progress >= 1 ? 0 : s.progress + 0.01 })), 600);

const LAUGHS = fakeMoments("laughs").map((m) => ({ ...m, peakS: m.startS + 1, peakExcessDb: 12 }));
const LOUD = fakeMoments("loud").map((m) => ({ ...m, peakS: m.startS + 1, peakExcessDb: 12 }));

export const isHour = (durationS: number) => Math.abs(durationS - HOUR_S) < 10;

/** The real analysis, with made-up moments for the hour-long recording. */
export function useProtoAnalysis(real: Analysis, durationS: number): Analysis {
  const finding = useProto((s) => s.finding);
  if (!isHour(durationS)) return real;
  return finding
    ? { ...real, spikes: LOUD, detector: "loudness", laugh: { kind: "running", fraction: 0.42 } }
    : { ...real, spikes: LAUGHS, detector: "laughter", laugh: { kind: "ready" } };
}

export function fakeExports(progress: number): LaneMark[] {
  return HOUR_EXPORTS.map(([segments, name, shared, running], i): LaneMark => {
    const range = { startS: segments[0].startS, endS: segments[segments.length - 1].endS, segments };
    if (running !== null) return { kind: "pending", ...range, jobId: `fake${i}`, fraction: progress, name, preset: "original" as never };
    const clip = { path: `/fake/${name ?? `Goblin Tunnels ${i}`}.mp4`, name, inS: range.startS, outS: range.endS, segments } as unknown as ExportedClip;
    return { kind: "finished", ...range, shared, clip };
  });
}
