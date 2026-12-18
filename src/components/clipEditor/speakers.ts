import type { TranscriptSpeaker } from "../../bindings";
import type { Doc } from "../../lib/correctionModel";

const COLORS = ["var(--accent)", "var(--kind-hype)", "var(--clip)", "var(--success)", "var(--kind-funny)", "var(--kind-other)", "#e879f9", "#38bdf8", "#facc15"];

const labelNumber = (label: string) => {
  const m = /(\d+)$/.exec(label);
  return m ? Number(m[1]) : -1;
};

/** One colour per Speaker label, the same wherever it shows. */
export const speakerColor = (label: string) => COLORS[Math.max(0, labelNumber(label)) % COLORS.length];

/** A named Speaker shows its Person, any other "Speaker n". */
export function speakerName(doc: Doc, speakers: readonly TranscriptSpeaker[], label: string): string {
  const id = doc.persons[label];
  const named = id != null ? speakers.find((s) => s.personId === id && s.name) : undefined;
  if (named?.name) return named.name;
  const n = labelNumber(label);
  return n >= 0 ? `Speaker ${n + 1}` : label;
}

/** Fireshare's suggestion for an unnamed Speaker, e.g. "lukas? 79%"; not part of the Correction. */
export function suggestionText(doc: Doc, speakers: readonly TranscriptSpeaker[], label: string): string | null {
  if (doc.persons[label] != null) return null;
  const s = speakers.find((x) => x.label === label && x.status === "suggested" && x.name);
  return s ? `${s.name}? ${Math.round((s.score ?? 0) * 100)}%` : null;
}
