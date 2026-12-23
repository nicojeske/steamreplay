import type { Person, TranscriptSpeaker } from "../../bindings";
import { labelNumber, suggestionFor, type Doc, type Suggestion } from "../../lib/correctionModel";

// PROTOTYPE (#143): colours of their own, none of which means anything else (no blue, teal, amber, white).
const COLORS = ["#b39cf5", "#f5907c", "#9bd05f", "#f08ab4", "#6fc3df", "#c9a98a", "#a3adc2", "#c98be0", "#b9bf6a"];

/** A label no word has: the target of a move to a new Speaker (a drag below the last row, a turn menu entry). */
export const NEW_SPEAKER = "+new";

/** One colour per Speaker label, the same wherever it shows. */
export const speakerColor = (label: string) => COLORS[Math.max(0, labelNumber(label)) % COLORS.length];

/** A Person's name: from the Persons list, else as the Clip Context named it. */
export function personNames(persons: readonly Person[], speakers: readonly TranscriptSpeaker[]): (id: number) => string {
  const names = new Map<number, string>();
  for (const s of speakers) if (s.personId !== null && s.name) names.set(s.personId, s.name);
  for (const p of persons) names.set(p.id, p.name);
  return (id) => names.get(id) ?? `Person ${id}`;
}

/** "Speaker n" for label `speaker_<n-1>`. */
export function speakerNumberName(label: string): string {
  const n = labelNumber(label);
  return n >= 0 ? `Speaker ${n + 1}` : label;
}

/** A named Speaker shows its Person, any other "Speaker n". */
export function speakerName(doc: Doc, personName: (id: number) => string, label: string): string {
  const id = doc.persons[label];
  return id != null ? personName(id) : speakerNumberName(label);
}

export const percent = (score: number) => `${Math.round(score * 100)}%`;

/** Fireshare's suggestion for an unnamed Speaker, e.g. "lukas? 79%"; not part of the Correction. */
export function suggestionText(doc: Doc, suggestions: Record<string, Suggestion>, label: string): string | null {
  const s = suggestionFor(doc, suggestions, label);
  return s ? `${s.name}? ${percent(s.score)}` : null;
}
