import type { Person, TranscriptSpeaker } from "../../bindings";
import { labelNumber, MIC_LABEL, type Doc } from "../../lib/correctionModel";

/** `--speaker-1` to `--speaker-9` in tokens.css. */
const COLORS = 9;

/** A label no word has: the target of a move to a new Speaker (a drag onto Add Speaker, a turn menu entry). */
export const NEW_SPEAKER = "+new";

/** One colour per Speaker label, the same wherever it shows. */
export const speakerColor = (label: string) =>
  label === MIC_LABEL ? "var(--speaker-mic)" : `var(--speaker-${(Math.max(0, labelNumber(label)) % COLORS) + 1})`;

/** "1 word", "3 words". */
export const wordCount = (n: number) => `${n} ${n === 1 ? "word" : "words"}`;

/** A Person's name: from the Persons list, else as the Clip Context named it. */
export function personNames(persons: readonly Person[], speakers: readonly TranscriptSpeaker[]): (id: number) => string {
  const names = new Map<number, string>();
  for (const s of speakers) if (s.personId !== null && s.name) names.set(s.personId, s.name);
  for (const p of persons) names.set(p.id, p.name);
  return (id) => names.get(id) ?? `Person ${id}`;
}

/** "Speaker n" for label `speaker_<n-1>`, "Recorder" for the Mic's. */
export function speakerNumberName(label: string): string {
  if (label === MIC_LABEL) return "Recorder";
  const n = labelNumber(label);
  return n >= 0 ? `Speaker ${n + 1}` : label;
}

/** A named Speaker shows its Person, any other "Recorder" or "Speaker n". */
export function speakerName(doc: Doc, personName: (id: number) => string, label: string): string {
  const id = doc.persons[label];
  return id != null ? personName(id) : speakerNumberName(label);
}
