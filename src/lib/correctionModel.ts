import type { ClipTranscript, CorrectionWord } from "../bindings";

/**
 * Pure correction model under the clip editor, the same as Fireshare's web editor
 * (`correctionModel.js`). A doc is the Clip transcript being corrected. Ops return a new doc and
 * never mutate; an op that changes nothing returns the doc it got. Times are seconds of the clip;
 * words stay sorted by start.
 */

export type Word = {
  /** Stable within the editor session: `w<n>` for the words loaded, `n<n>` for inserted ones. */
  id: string;
  text: string;
  start: number;
  end: number;
  speaker: string;
  /** Scribe's confidence; `null` once someone touched the word. */
  logprob: number | null;
  unsure: boolean;
  /** Edited, confirmed or inserted in this editor. */
  touched?: boolean;
};

export type Doc = {
  words: Word[];
  /** The Speakers' Persons: label → Person id, `null` for a Speaker with no words that must be kept. */
  persons: Record<string, number | null>;
  /** Every Speaker label the clip has had (never shrinks), so a new Speaker gets a label no Speaker row has. */
  known: string[];
  /** Next number for an inserted word's id. */
  seq: number;
};

/** The body of a Correction save, minus `extends`. */
export type SaveBody = { words: CorrectionWord[]; persons: Record<string, number | null> };

/**
 * The doc for a Clip Context transcript. Persons are the confirmed Speakers' (a suggestion is not
 * part of a Correction until someone accepts it); a Speaker with no words keeps its place with a
 * null Person.
 */
export function fromTranscript(transcript: ClipTranscript | null): Doc {
  const words: Word[] = (transcript?.words ?? []).map((w, i) => ({
    id: `w${i}`,
    text: w.text,
    start: w.start,
    end: w.end,
    speaker: w.speaker,
    logprob: w.logprob,
    unsure: w.unsure,
  }));
  const speakers = transcript?.speakers ?? [];
  const spoken = new Set(words.map((w) => w.speaker));
  const persons: Record<string, number | null> = {};
  for (const s of speakers) {
    if (s.status === "confirmed" && s.personId !== null) persons[s.label] = s.personId;
    else if (!spoken.has(s.label)) persons[s.label] = null;
  }
  const known = [...new Set([...speakers.map((s) => s.label), ...spoken])];
  return { words, persons, known, seq: words.length };
}

/** The whole word list and the Speakers' Persons. `logprob` goes only with words nobody touched. */
export function toSave(doc: Doc): SaveBody {
  return {
    words: doc.words.map((w) => ({ text: w.text, start: w.start, end: w.end, speaker: w.speaker, logprob: w.logprob })),
    persons: { ...doc.persons },
  };
}

const touch = (w: Word, patch: Partial<Word>): Word => ({ ...w, ...patch, logprob: null, unsure: false, touched: true });

/** Length of an inserted word when there is no next word to fill up to. */
const INSERT_S = 0.3;
const ms = (t: number) => Math.round(t * 1000) / 1000;

/**
 * Edits word `id` to `text`. The edited word keeps its timing; an empty text deletes it; extra
 * words are inserted after it, sharing the gap up to the next word. An unsure word saved unchanged
 * counts as checked: touched, so never unsure again.
 */
export function editWord(doc: Doc, id: string, text: string): Doc {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  const i = doc.words.findIndex((w) => w.id === id);
  if (i < 0) return doc;
  if (parts.length === 0) return deleteWord(doc, id);
  const w = doc.words[i];
  const [first, ...extra] = parts;
  if (w.text === first && !w.unsure && extra.length === 0) return doc;
  const edited = w.text === first && !w.unsure ? w : touch(w, { text: first });
  const next = doc.words[i + 1] as Word | undefined;
  const gapEnd = next ? Math.max(w.end, next.start) : w.end + INSERT_S * extra.length;
  const step = (gapEnd - w.end) / Math.max(1, extra.length);
  const added: Word[] = extra.map((t, k) => ({
    id: `n${doc.seq + k}`,
    text: t,
    start: ms(w.end + k * step),
    end: ms(w.end + (k + 1) * step),
    speaker: w.speaker,
    logprob: null,
    unsure: false,
    touched: true,
  }));
  const words = [...doc.words];
  words.splice(i, 1, edited, ...added);
  return { ...doc, words, seq: doc.seq + added.length };
}

export function deleteWord(doc: Doc, id: string): Doc {
  const words = doc.words.filter((w) => w.id !== id);
  return words.length === doc.words.length ? doc : { ...doc, words };
}

const labelNumber = (l: string) => {
  const m = /(\d+)$/.exec(l);
  return m ? Number(m[1]) : -1;
};
const byLabel = (a: string, b: string) => labelNumber(a) - labelNumber(b) || (a < b ? -1 : a > b ? 1 : 0);

/** The doc's Speakers in label order: every word label plus every key of `persons`, as the server counts them. */
export function speakerLabels(doc: Doc): string[] {
  return [...new Set([...doc.words.map((w) => w.speaker), ...Object.keys(doc.persons)])].sort(byLabel);
}

/** A run of words of one Speaker. */
export type Turn = { speaker: string; start: number; end: number; words: Word[] };

/** The server's `scribe.TURN_GAP_S`: a longer pause within one Speaker starts a turn. */
const TURN_GAP_S = 2.0;

/** Turns rebuilt from the words. */
export function buildTurns(words: readonly Word[]): Turn[] {
  const turns: Turn[] = [];
  for (const w of words) {
    const last = turns[turns.length - 1] as Turn | undefined;
    if (last && last.speaker === w.speaker && w.start - last.end <= TURN_GAP_S) {
      last.words.push(w);
      last.end = Math.max(last.end, w.end);
    } else turns.push({ speaker: w.speaker, start: w.start, end: w.end, words: [w] });
  }
  return turns;
}

/** Session undo: the docs before each edit made since the editor opened. Nothing is kept server-side; an undo is saved like any edit. */
export type Session = { doc: Doc; history: Doc[] };

export const startSession = (doc: Doc): Session => ({ doc, history: [] });

/** The session after an edit produced `next` (no step when the edit changed nothing). */
export const record = (session: Session, next: Doc): Session =>
  next === session.doc ? session : { doc: next, history: [...session.history, session.doc] };

export const canUndo = (session: Session) => session.history.length > 0;

export const undo = (session: Session): Session =>
  canUndo(session) ? { doc: session.history[session.history.length - 1], history: session.history.slice(0, -1) } : session;

/** A word stops being current this long after it ended (silence). */
const HIGHLIGHT_GRACE_S = 1;

/** Id of the word being spoken at second `t`, or `null` (before the first word, in a pause). */
export function currentWordId(words: readonly Word[], t: number): string | null {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && t <= words[found].end + HIGHLIGHT_GRACE_S ? words[found].id : null;
}

/** The next (`dir` 1) or previous (`dir` −1) unsure word from second `from`, for J and K. */
export function unsureWord(words: readonly Word[], from: number, dir: 1 | -1): Word | null {
  const list = words.filter((w) => w.unsure);
  const hit = dir === 1 ? list.find((u) => u.start > from + 0.05) : [...list].reverse().find((u) => u.start < from - 0.05);
  return hit ?? null;
}
