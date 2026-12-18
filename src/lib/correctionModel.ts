import type { ClipTranscript, CorrectionWord, TranscriptSpeaker } from "../bindings";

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

/**
 * What leaving a word's field (a click elsewhere) does: the typed text when it differs from the
 * word, so typing is never dropped silently; `null` when unchanged. Unchanged must not be sent:
 * `editWord` takes an unsure word saved as it is for checked, and a stray blur is no check.
 */
export function textOnBlur(original: string, typed: string): string | null {
  return typed !== original ? typed : null;
}

export function deleteWord(doc: Doc, id: string): Doc {
  const words = doc.words.filter((w) => w.id !== id);
  return words.length === doc.words.length ? doc : { ...doc, words };
}

/** The trailing number of a Speaker label (`speaker_2` is 2); -1 for a label without one. */
export const labelNumber = (l: string) => {
  const m = /(\d+)$/.exec(l);
  return m ? Number(m[1]) : -1;
};
const byLabel = (a: string, b: string) => labelNumber(a) - labelNumber(b) || (a < b ? -1 : a > b ? 1 : 0);

/** The doc's Speakers in label order: every word label plus every key of `persons`, as the server counts them. */
export function speakerLabels(doc: Doc): string[] {
  return [...new Set([...doc.words.map((w) => w.speaker), ...Object.keys(doc.persons)])].sort(byLabel);
}

// Speaker ops. A Speaker is a label: every word label plus every key of `persons` (a Speaker with
// no words, e.g. one just added, is kept by a `null` Person), as the server counts them.

/** Several words relabelled at once, as one edit: `{wordId: label}`. Relabelled words are touched. */
function relabel(doc: Doc, changes: Record<string, string>): Doc {
  const moves = (w: Word) => changes[w.id] !== undefined && changes[w.id] !== w.speaker;
  if (!doc.words.some(moves)) return doc;
  return { ...doc, words: doc.words.map((w) => (moves(w) ? touch(w, { speaker: changes[w.id] }) : w)) };
}

/** Moves words `ids` to Speaker `label` (1–9). */
export const moveWords = (doc: Doc, ids: readonly string[], label: string): Doc =>
  relabel(doc, Object.fromEntries(ids.map((id) => [id, label])));

/** The label a new Speaker gets: one past every label the doc has or the clip had. */
export function nextLabel(doc: Doc): string {
  return `speaker_${Math.max(-1, ...[...doc.known, ...speakerLabels(doc)].map(labelNumber)) + 1}`;
}

const withLabel = (doc: Doc, label: string): Doc => ({ ...doc, known: [...new Set([...doc.known, label])] });

/** A new Speaker with no words yet, for a voice Scribe missed (words are moved to it with 1–9). */
export function addSpeaker(doc: Doc): Doc {
  const label = nextLabel(doc);
  return withLabel({ ...doc, persons: { ...doc.persons, [label]: null } }, label);
}

/** Splits words `ids` off into a new Speaker (N): no Person, no suggestion. */
export function splitWords(doc: Doc, ids: readonly string[]): Doc {
  if (ids.length === 0) return doc;
  const label = nextLabel(doc);
  const next = moveWords(doc, ids, label);
  return next === doc ? doc : withLabel(next, label);
}

/** A run of words of one Speaker. */
export type Turn = { speaker: string; start: number; end: number; words: Word[] };

type Persons = Doc["persons"];

const spoken = (doc: Doc, label: string) => doc.words.some((w) => w.speaker === label);

/**
 * `persons` with `label` set to `personId`. A Speaker with words and no Person needs no entry; one
 * without words keeps a `null` entry, or it would be gone.
 */
function named(doc: Doc, persons: Persons, label: string, personId: number | null): Persons {
  const out = { ...persons };
  if (personId === null && spoken(doc, label)) delete out[label];
  else out[label] = personId;
  return out;
}

function samePersons(a: Persons, b: Persons): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && a[k] === b[k]);
}

/** Names Speaker `label` as Person `personId`, or makes it anonymous with `null`. */
export function setPerson(doc: Doc, label: string, personId: number | null): Doc {
  const persons = named(doc, doc.persons, label, personId);
  return samePersons(persons, doc.persons) ? doc : { ...doc, persons };
}

/**
 * Merges Speaker `from` into `into`: all of `from`'s words go to `into`, `from` is gone, and `into`
 * is Person `keepPersonId` (the one the reviewer picked to stay; `null`: anonymous).
 */
export function mergeSpeakers(doc: Doc, from: string, into: string, keepPersonId: number | null): Doc {
  if (from === into) return doc;
  const moved = moveWords(
    doc,
    doc.words.filter((w) => w.speaker === from).map((w) => w.id),
    into,
  );
  const rest = { ...moved.persons };
  delete rest[from];
  return { ...moved, persons: named(moved, rest, into, keepPersonId) };
}

/** Fireshare's suggested Person for a Speaker. Not part of the Correction until someone accepts it. */
export type Suggestion = { personId: number; name: string; score: number };

/** The suggestions of a Clip Context transcript, by label. */
export function suggestionsOf(transcript: ClipTranscript | null): Record<string, Suggestion> {
  const out: Record<string, Suggestion> = {};
  for (const s of transcript?.speakers ?? []) {
    if (s.status === "suggested" && s.personId !== null) out[s.label] = { personId: s.personId, name: s.name ?? `Person ${s.personId}`, score: s.score ?? 0 };
  }
  return out;
}

/** The suggestion to show for Speaker `label`: only while it has no Person. */
export function suggestionFor(doc: Doc, suggestions: Record<string, Suggestion>, label: string): Suggestion | null {
  return doc.persons[label] == null && speakerLabels(doc).includes(label) ? (suggestions[label] ?? null) : null;
}

/** Accepts every suggestion still showing, as one edit. */
export function acceptAll(doc: Doc, suggestions: Record<string, Suggestion>): Doc {
  let persons = doc.persons;
  for (const label of speakerLabels(doc)) {
    const s = suggestionFor(doc, suggestions, label);
    if (s) persons = named(doc, persons, label, s.personId);
  }
  return persons === doc.persons ? doc : { ...doc, persons };
}

const mid = (w: Word) => (w.start + w.end) / 2;

/**
 * A dragged boundary between neighbouring turns `before` and `after` (from `buildTurns`) dropped at
 * second `at`: their words centred before it go to `before`'s Speaker, the rest to `after`'s.
 */
export function moveBoundary(doc: Doc, before: Turn, after: Turn, at: number): Doc {
  const changes: Record<string, string> = {};
  for (const w of [...before.words, ...after.words]) changes[w.id] = mid(w) < at ? before.speaker : after.speaker;
  return relabel(doc, changes);
}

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

/** How an edit is stored: as the whole Correction, or (names only) one Speaker PUT per changed label. */
export type SaveRoute = { via: "correction" } | { via: "speakers"; names: Record<string, number | null> };

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * How the edit from `prev` to `next` is stored. On a clip with no Correction, an edit that only
 * changes Speakers' Persons goes through the Speaker route, so naming alone never starts a
 * Correction. Any word or Speaker-label edit, or any edit once the clip has a Correction, is a
 * Correction save.
 */
export function saveRoute(prev: Doc, next: Doc, hasCorrection: boolean): SaveRoute {
  if (hasCorrection) return { via: "correction" };
  const labels = speakerLabels(next);
  if (!sameJson(speakerLabels(prev), labels) || !sameJson(toSave(prev).words, toSave(next).words)) return { via: "correction" };
  const names: Record<string, number | null> = {};
  for (const l of labels) {
    const now = next.persons[l] ?? null;
    if ((prev.persons[l] ?? null) !== now) names[l] = now;
  }
  return { via: "speakers", names };
}

/**
 * The Speaker was split off or added in an editor: Fireshare has no voice for it, so "no
 * suggestion" is a fact. `speakers` are the Clip Context's; `hasVoice` says an embedded Speaker
 * row exists. A clip with no voice at all (embedding not done) has none to compare.
 */
export function isAddedInEditor(speakers: readonly Pick<TranscriptSpeaker, "label" | "hasVoice">[], label: string): boolean {
  return speakers.some((s) => s.hasVoice) && !speakers.some((s) => s.label === label && s.hasVoice);
}
