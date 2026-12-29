import type { ClipTranscript, CorrectionWord, TranscriptSpeaker } from "../bindings";
import { roundS } from "./laneGeometry";

/**
 * Pure correction model under the clip editor, a port of Fireshare's web editor model
 * (`correctionModel.js`). Its Crosstalk rules and turns match Fireshare e0b3d6d9 (the
 * spec #73 merge; main e982b5ff), see Fireshare's ADR-0001 "Crosstalk in Corrections": words of
 * different Speakers may overlap, one Speaker's own words never do. A doc is the Clip transcript
 * being corrected. Where typed words go differs from Fireshare on purpose (spec #206): it spreads them
 * evenly over the free room, here they get natural lengths (`naturalLength`, `spread`), so the same edit
 * gives other times there. Ops return a new doc and never mutate; an op that changes nothing returns the
 * doc it got. Times are seconds of the clip; words stay sorted by start.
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
  /**
   * Created by a text edit and not placed by anyone yet (session only: `toSave` and
   * `fromTranscript` never carry it), so the lane can mark it until someone retimes it.
   */
  added?: boolean;
};

export type Doc = {
  words: Word[];
  /** The Speakers' Persons: label → Person id, `null` for a Speaker with no words that must be kept. */
  persons: Record<string, number | null>;
  /** Every Speaker label the clip has had (never shrinks), so a new Speaker gets a label no Speaker row has. */
  known: string[];
  /** Next number for an inserted word's id. */
  seq: number;
  /**
   * The Recorder's name was cleared and none given since (session only). `persons` alone can't tell
   * that from a Recorder merged away, once they have no words.
   */
  recorderCleared?: boolean;
};

/** The body of a Correction save, minus `extends`. */
export type SaveBody = { words: CorrectionWord[]; persons: Record<string, number | null>; recorderCleared?: boolean };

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
    ...(doc.recorderCleared ? { recorderCleared: true } : {}),
  };
}

const sortByStart = <T extends { start: number }>(words: readonly T[]): T[] => [...words].sort((a, b) => a.start - b.start);


// Word lengths and gaps, in seconds.
/** A word added at a point ("Add a word here"), before its text is known. */
export const DEFAULT_WORD_S = 0.3;
/** An added word never gets shorter. */
const MIN_WORD_S = 0.02;
/** A gap under this is no room: words inserted after a word share its own span with it instead. */
const MIN_GAP_S = 0.1;
/** The playhead shows where typed words end only if it is further than this past the old word's end: a word that was played leaves it at about its end. */
const PLAYHEAD_PAST_S = 0.1;
/** Neighbours of one Speaker closer than this touch: they share an edge. */
const TOUCH_S = 0.01;

const touch = (w: Word, patch: Partial<Word>): Word => ({ ...w, ...patch, logprob: null, unsure: false, touched: true });

/** Where one Speaker's own words would overlap: the Speaker and the start of the later word. */
export type Clash = { speaker: string; at: number };

/** Called with the first new clash when an edit is refused for it. */
export type OnClash = (clash: Clash) => void;

/**
 * Crosstalk: one Speaker's own words never overlap. Every same-Speaker overlap in `words`, earliest
 * first. Touching words and zero-length words are fine.
 */
function clashesOf(words: readonly Word[]): Clash[] {
  const out: Clash[] = [];
  const ends = new Map<string, number>();
  for (const w of sortByStart(words)) {
    const prev = ends.get(w.speaker);
    if (prev !== undefined && roundS(prev - w.start) > 0) out.push({ speaker: w.speaker, at: w.start });
    ends.set(w.speaker, Math.max(prev ?? -Infinity, w.end));
  }
  return out;
}

/** The first same-Speaker overlap `after` has that `before` did not: what an edit would newly break. */
function newClash(before: readonly Word[], after: readonly Word[]): Clash | null {
  const had = clashesOf(before);
  return clashesOf(after).find((c) => !had.some((h) => h.speaker === c.speaker && h.at === c.at)) ?? null;
}

/**
 * The doc with every same-Speaker overlap trimmed away: the earlier word ends where the later one
 * starts. For a Correction saved before overlaps were refused, so it can be saved again. The same
 * doc when none overlap.
 */
export function trimSelfOverlaps(doc: Doc): Doc {
  const last = new Map<string, number>(); // Speaker → index (in doc.words) of its latest word
  let words = doc.words;
  for (const w of sortByStart(doc.words.map((x, idx) => ({ ...x, idx })))) {
    const p = last.get(w.speaker);
    const prev = p === undefined ? null : words[p];
    if (p !== undefined && prev && roundS(prev.end - w.start) > 0) {
      if (words === doc.words) words = [...words];
      words[p] = { ...prev, end: w.start };
    }
    last.set(w.speaker, w.idx);
  }
  return words === doc.words ? doc : { ...doc, words };
}

/** The first same-Speaker overlap in `words`, or null. */
export const firstClash = (words: readonly Word[]): Clash | null => clashesOf(words)[0] ?? null;

/** "Speaker 2 already speaks at 12.3 s": the flash for a refused edit. */
export const clashMessage = (clash: Clash, nameOf: (label: string) => string): string => `${nameOf(clash.speaker)} already speaks at ${clash.at.toFixed(1)} s`;

/**
 * The stretches `{lo, hi}` between Speaker `label`'s own words, in order, within 0..`end` (other
 * Speakers do not count). Words in `ignore` (ids) are treated as absent, e.g. the ones being moved.
 */
export function speakerGaps(words: readonly Word[], label: string, end: number, ignore: readonly string[] = []): Gap[] {
  const gaps: Gap[] = [];
  let lo = 0;
  for (const u of sortByStart(words.filter((x) => x.speaker === label && !ignore.includes(x.id)))) {
    if (u.start >= lo) gaps.push({ lo, hi: u.start });
    lo = Math.max(lo, u.end);
  }
  gaps.push({ lo, hi: end });
  return gaps;
}

/** A free stretch of one Speaker's row, in seconds. */
export type Gap = { lo: number; hi: number };

/**
 * The free stretch of Speaker `label` around second `at`, within 0..`duration`; null when `at` is
 * inside one of its words.
 */
export function freeGap(words: readonly Word[], label: string, at: number, duration: number, ignore: readonly string[] = []): Gap | null {
  if (words.some((w) => w.speaker === label && !ignore.includes(w.id) && w.start < at && at < w.end)) return null;
  const around = speakerGaps(words, label, duration, ignore).filter((g) => g.lo <= at && at <= g.hi);
  if (around.length === 0) return null;
  return { lo: Math.max(...around.map((g) => g.lo)), hi: Math.min(...around.map((g) => g.hi)) };
}

/** A word an op adds to `doc` as its `k`-th new one: placed by nobody yet, so `added` and touched. */
const newWord = (doc: Doc, k: number, text: string, start: number, end: number, speaker: string): Word => ({
  id: `n${doc.seq + k}`,
  text,
  start,
  end,
  speaker,
  logprob: null,
  unsure: false,
  touched: true,
  added: true,
});

const wordsOf = (text: string) => text.trim().split(/\s+/).filter(Boolean);

// How long a typed text takes to say. Measured on 1144 words of 20 clips with Scribe's times (spec #206).

/** Seconds per unit of `weightOf`, at pace 1. */
const S_PER_WEIGHT = 0.063;
/** From fewer of a Speaker's words there is no pace to tell. */
const PACE_WORDS = 5;
const PACE_MIN = 0.5;
const PACE_MAX = 2;

/**
 * How long a word takes next to others: its syllables + half its letters, at least one of each. A group
 * of vowels is one syllable (ei, äu, ie). Digits count as letters, punctuation doesn't count.
 */
function weightOf(text: string): number {
  const letters = text.normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "");
  const syllables = letters.match(/[aeiouy]+/gi)?.length ?? 0;
  return Math.max(1, syllables) + Math.max(1, [...letters].length) / 2;
}

/**
 * How fast Speaker `label` talks in this clip: the median of real to estimated length over their words,
 * 1 being usual and more being slower. Words typed and not placed yet have only a guessed length.
 */
function paceOf(words: readonly Word[], label: string): number {
  const ratios = words
    .filter((w) => w.speaker === label && !w.added)
    .map((w) => (w.end - w.start) / (weightOf(w.text) * S_PER_WEIGHT))
    .sort((a, b) => a - b);
  if (ratios.length < PACE_WORDS) return 1;
  const half = ratios.length / 2;
  const median = (ratios[Math.ceil(half) - 1] + ratios[Math.floor(half)]) / 2;
  return Math.max(PACE_MIN, Math.min(PACE_MAX, median));
}

/** How long Speaker `label` takes to say `text`, in seconds, judged by its words and by the Speaker's other `words`. */
export const naturalLength = (words: readonly Word[], label: string, text: string): number =>
  wordsOf(text).reduce((sum, t) => sum + weightOf(t), 0) * S_PER_WEIGHT * paceOf(words, label);

/** `texts` said one after the other over `from`..`to`: each gets time by its weight, without pauses and at least 20 ms. Runs past `to` only when there is no room for that. */
function spread(texts: readonly string[], from: number, to: number): Span[] {
  const end = Math.max(to, roundS(from + MIN_WORD_S * texts.length));
  const weights = texts.map(weightOf);
  const total = weights.reduce((a, b) => a + b, 0);
  let start = from;
  let said = 0;
  return weights.map((weight, k) => {
    said += weight;
    const left = weights.length - 1 - k;
    const share = Math.min(roundS(from + ((end - from) * said) / total), roundS(end - MIN_WORD_S * left));
    const span = { start, end: left === 0 ? end : Math.max(share, roundS(start + MIN_WORD_S)) };
    start = span.end;
    return span;
  });
}

/** Where Speaker `label`'s words end their free room after `w`: at the next one's start, or the clip's end. */
const roomAfter = (doc: Doc, w: Word, duration: number): number =>
  Math.max(w.end, doc.words.slice(doc.words.indexOf(w) + 1).find((u) => u.speaker === w.speaker)?.start ?? duration);

/**
 * The doc with the `typed` words, one Speaker's one after the other, of which the first can be there
 * already. If they run past `limit`, the end of the Speaker's free room, that Speaker's later words are
 * shifted later whole (same length, not touched); other Speakers' words stay where they are.
 */
function place(doc: Doc, typed: readonly Word[], limit: number): Doc {
  const [first] = typed;
  const edits = doc.words.some((w) => w.id === first.id);
  const rest = edits ? doc.words.flatMap((w) => (w.id === first.id ? typed : [w])) : [...doc.words, ...typed];
  const ids = new Set(typed.map((w) => w.id));
  let at = typed[typed.length - 1].end;
  const words = sortByStart(rest).map((w) => {
    if (w.speaker !== first.speaker || ids.has(w.id) || w.start < limit || roundS(at - w.start) <= 0) return w;
    const start = at;
    at = roundS(start + w.end - w.start);
    return { ...w, start, end: at };
  });
  return { ...doc, words: sortByStart(words), seq: doc.seq + typed.length - (edits ? 1 : 0) };
}

/** New words of Speaker `label`: `texts`, each at its span. */
const wordsAt = (doc: Doc, texts: readonly string[], spans: readonly Span[], label: string): Word[] =>
  spans.map(({ start, end }, k) => newWord(doc, k, texts[k], start, end, label));

/** `texts` as new words of Speaker `label` over `from`..`to`. */
const newWords = (doc: Doc, texts: readonly string[], label: string, from: number, to: number): Word[] =>
  wordsAt(doc, texts, spread(texts, from, to), label);

/**
 * Edits word `id` to `text`. One word keeps the old one's timing; an empty text deletes it. Several share
 * a range (`spread`) that starts where the old word did. It ends at the `playhead`, if that is past the
 * old word and not implausibly far (twice the natural length); else at the old word's end, or later if the
 * text naturally needs longer. It never runs into the Speaker's next word or past `duration`. All of them
 * are `added` then, the first too: its end is as much a guess. An unsure word saved unchanged counts as
 * checked: touched, so never unsure again.
 */
export function editWord(doc: Doc, id: string, text: string, duration = Infinity, playhead: number | null = null): Doc {
  const parts = wordsOf(text);
  const w = doc.words.find((u) => u.id === id);
  if (!w) return doc;
  if (parts.length === 0) return deleteWords(doc, [id]);
  if (parts.length === 1) {
    if (w.text === parts[0] && !w.unsure) return doc;
    return { ...doc, words: doc.words.map((u) => (u === w ? touch(w, { text: parts[0] }) : u)) };
  }
  const natural = naturalLength(doc.words, w.speaker, text);
  const shown = playhead !== null && roundS(playhead - w.end) > PLAYHEAD_PAST_S && roundS(playhead - w.start) <= roundS(2 * natural);
  const end = shown ? playhead : Math.max(w.end, w.start + natural);
  const limit = roomAfter(doc, w, duration);
  const [first, ...more] = spread(parts, w.start, end < limit ? roundS(end) : limit);
  return place(doc, [touch(w, { text: parts[0], ...first, added: true }), ...wordsAt(doc, parts.slice(1), more, w.speaker)], limit);
}

/** The id the next word an op adds to `doc` gets. */
export const nextWordId = (doc: Doc): string => `n${doc.seq}`;

/**
 * "Insert word after" word `id`: the typed `text` becomes new words from its end on, with their natural
 * length, up to the Speaker's next word or `duration`. With no real gap there (under 0.1 s) they share
 * the word's own span with it; the word keeps its text. Empty text or an unknown word returns the same doc.
 */
export function insertAfter(doc: Doc, id: string, text: string, duration: number): Doc {
  const w = doc.words.find((u) => u.id === id);
  const parts = wordsOf(text);
  if (!w || parts.length === 0) return doc;
  const limit = roomAfter(doc, w, duration);
  if (roundS(limit - w.end) >= MIN_GAP_S) {
    const end = w.end + naturalLength(doc.words, w.speaker, text);
    return place(doc, newWords(doc, parts, w.speaker, w.end, end < limit ? roundS(end) : limit), limit);
  }
  const [own, ...more] = spread([w.text, ...parts], w.start, w.end);
  return place(doc, [{ ...w, ...own }, ...wordsAt(doc, parts, more, w.speaker)], limit);
}

/** Stands for a word that is not typed yet: about 0.3 s. */
const SOME_WORD = "wieder";

/** About where the word "Insert word after" `id` adds will land, for its field to sit on before anything is typed; null for an unknown word. */
export function insertAfterSpan(doc: Doc, id: string, duration: number): Span | null {
  const added = insertAfter(doc, id, SOME_WORD, duration).words.find((w) => w.id === nextWordId(doc));
  return added ? { start: added.start, end: added.end } : null;
}

/**
 * The selection of exactly the words a text edit from `before` to `after` typed: the new ones and the
 * `edited` one, if there was one; null when none is there.
 */
export function typedRange(before: Doc, after: Doc, edited?: string): Range | null {
  const had = new Set(before.words.map((w) => w.id));
  const typed = after.words.filter((w) => w.id === edited || !had.has(w.id));
  return typed.length > 0 ? rangeOf(typed) : null;
}

/** A word's span on the lane, in seconds. */
export type Span = { start: number; end: number };

/** A span `t0`..`t1` (any order) clamped into `gap`; null when under the minimum word length (20 ms). */
function clampSpan(gap: Gap, t0: number, t1: number): Span | null {
  const start = roundS(Math.max(gap.lo, Math.min(t0, t1)));
  const end = roundS(Math.min(gap.hi, Math.max(t0, t1)));
  return end - start >= MIN_WORD_S ? { start, end } : null;
}

/**
 * The span a drag from `t0` to `t1` draws for Speaker `label`: ordered, then clamped to the free gap
 * of the Speaker's own row around `t0` (Crosstalk with other Speakers is fine). null when `t0` is
 * inside one of the Speaker's words, or the span is under 20 ms (a click).
 */
export function drawSpan(words: readonly Word[], label: string, t0: number, t1: number, duration: number): Span | null {
  const gap = freeGap(words, label, t0, duration);
  return gap && clampSpan(gap, t0, t1);
}

/**
 * The span of a default-length word (0.3 s) for Speaker `label` at second `at`: starts at `at`
 * (pulled back when the gap ends sooner), clamped to the Speaker's free gap. null when `at` is inside
 * one of its words or the gap is too small.
 */
export function defaultSpan(words: readonly Word[], label: string, at: number, duration: number): Span | null {
  const gap = freeGap(words, label, at, duration);
  if (!gap) return null;
  const len = Math.min(DEFAULT_WORD_S, gap.hi - gap.lo);
  const start = Math.min(at, gap.hi - len);
  return clampSpan(gap, start, start + len);
}

/**
 * Words drawn on Speaker `label`'s row over `start`..`end` (clamped as `drawSpan` says), with the typed
 * `text`: they share exactly that span (`spread`). Nothing is added for an empty text, so a draw left
 * empty leaves the doc as it was. They are `added` until someone places them. Draw and text are one op,
 * hence one undo step.
 */
export function drawWord(doc: Doc, label: string, start: number, end: number, duration: number, text: string): Doc {
  const parts = wordsOf(text);
  const span = drawSpan(doc.words, label, start, end, duration);
  return parts.length === 0 || !span ? doc : place(doc, newWords(doc, parts, label, span.start, span.end), span.end);
}

/**
 * What leaving a word's field (a click elsewhere) does: the typed text when it differs from the
 * word, so typing is never dropped silently; `null` when unchanged. Unchanged must not be sent:
 * `editWord` takes an unsure word saved as it is for checked, and a stray blur is no check.
 */
export function textOnBlur(original: string, typed: string): string | null {
  return typed !== original ? typed : null;
}

/** Deletes exactly the words `ids`. Nothing to delete returns the same doc. */
export function deleteWords(doc: Doc, ids: readonly string[]): Doc {
  if (ids.length === 0) return doc;
  const gone = new Set(ids);
  const words = doc.words.filter((w) => !gone.has(w.id));
  return words.length === doc.words.length ? doc : { ...doc, words };
}

/**
 * A new line of Speaker `label`, for words Scribe missed: the words of `text` with their natural length,
 * from `from` (the end of the line above, or the clip's start) on, over other Speakers if need be. It never
 * overlaps the Speaker's own words: when it does not fit where it would go, it moves later to the first
 * free stretch of theirs it fits. If none is left up to `duration`, it goes to the longest there is, from
 * before `from` if that has room; without any, the words share the span of the Speaker's word there, like
 * "Insert word after". The words are `added`. Empty text returns the same doc.
 */
export function insertLine(doc: Doc, label: string, text: string, from: number, duration: number): Doc {
  const parts = wordsOf(text);
  if (parts.length === 0) return doc;
  const natural = roundS(naturalLength(doc.words, label, text));
  const gaps = speakerGaps(doc.words, label, duration).filter((g) => g.hi >= from);
  const fits = gaps.find((g) => roundS(g.hi - Math.max(from, g.lo)) >= natural);
  const room = (g: Gap) => Math.min(natural, roundS(g.hi - g.lo));
  const gap = fits ?? gaps.reduce((best, g) => (room(g) > room(best) ? g : best), { lo: from, hi: from });
  const own = sortByStart(doc.words.filter((w) => w.speaker === label));
  const beside: Word | undefined = [...own].reverse().find((w) => w.start <= from) ?? own[0];
  if (!fits && beside && room(gap) < MIN_GAP_S) return insertAfter(doc, beside.id, text, duration);
  const start = roundS(Math.max(gap.lo, Math.min(Math.max(from, gap.lo), gap.hi - natural)));
  return withLabel(place(doc, newWords(doc, parts, label, start, Math.min(gap.hi, roundS(start + natural))), gap.hi), label);
}

/** The ways a word is retimed: `move` shifts it whole, `start` / `end` drag one edge. */
export const RETIME = { MOVE: "move", START: "start", END: "end" } as const;
export type RetimeMode = (typeof RETIME)[keyof typeof RETIME];
/** One end of a word, or of several stretched together. */
export type Edge = Exclude<RetimeMode, "move">;

/** What a retime changes: the word's new span, then a neighbour's whose shared edge moves along. */
export type RetimePlan = { id: string; start: number; end: number }[];

/**
 * How far an `edge` at `now` can go towards `other`, the Speaker's neighbouring word on that side. One
 * closer than 10 ms shares the edge and gives way, down to its minimum length.
 */
function edgeLimit(other: Word | undefined, edge: Edge, now: number, duration: number): number {
  if (edge === RETIME.START) return !other ? 0 : roundS(now - other.end) < TOUCH_S ? other.start + MIN_WORD_S : other.end;
  return !other ? duration : roundS(other.start - now) < TOUCH_S ? other.end - MIN_WORD_S : other.start;
}

/** What `other` gives way, in a plan: nothing, unless the `edge` now at `to` is inside it. */
function givenWay(other: Word | undefined, edge: Edge, to: number): RetimePlan {
  if (!other) return [];
  if (edge === RETIME.START) return to < other.end ? [{ id: other.id, start: other.start, end: to }] : [];
  return to > other.start ? [{ id: other.id, start: to, end: other.end }] : [];
}

/**
 * What retiming word `id` changes (neighbours are the word's own Speaker's: other Speakers' words
 * can be run over, Crosstalk), the word first, then a touching neighbour whose shared edge moves
 * along; [] when nothing changes. `mode` MOVE: `t` is the new start, the length kept; START or END:
 * `t` is the new edge. A word never crosses its neighbours, goes below 0 or runs past `duration`,
 * and stays at least 20 ms long. A move only clamps; an edge dragged into a neighbour closer than
 * 10 ms (they share an edge) pushes the neighbour's edge along, to at most its minimum length. An
 * edge dragged away from that neighbour leaves it alone, opening a pause between the two.
 */
export function planRetime(words: readonly Word[], id: string, mode: RetimeMode, t: number, duration: number): RetimePlan {
  const w = words.find((u) => u.id === id);
  if (!w) return [];
  const gap = freeGap(words, w.speaker, mid(w), duration, [id]);
  if (!gap) return [];
  const mine = sortByStart(words.filter((u) => u.speaker === w.speaker));
  const i = mine.indexOf(w);
  const prev = mine[i - 1] as Word | undefined;
  const next = mine[i + 1] as Word | undefined;
  const clamp = (lo: number, hi: number) => (lo > hi ? null : roundS(Math.max(lo, Math.min(hi, t))));
  let start = w.start;
  let end = w.end;
  const out: RetimePlan = [];
  if (mode === RETIME.MOVE) {
    const len = roundS(w.end - w.start);
    const s = clamp(gap.lo, gap.hi - len);
    if (s === null) return [];
    start = s;
    end = roundS(s + len);
  } else if (mode === RETIME.START) {
    const s = clamp(edgeLimit(prev, RETIME.START, w.start, duration), w.end - MIN_WORD_S);
    if (s === null) return [];
    start = s;
    out.push(...givenWay(prev, RETIME.START, s));
  } else {
    const e = clamp(w.start + MIN_WORD_S, edgeLimit(next, RETIME.END, w.end, duration));
    if (e === null) return [];
    end = e;
    out.push(...givenWay(next, RETIME.END, e));
  }
  if (start !== w.start || end !== w.end) out.unshift({ id: w.id, start, end });
  else if (out.length === 1 && out[0].id !== w.id) return [];
  return out;
}

/** A word someone placed (retimed, moved) is touched like an edited one, and no longer `added`. */
const touchPlaced = (w: Word, patch: Partial<Word>): Word => {
  const placed = touch(w, patch);
  delete placed.added;
  return placed;
};

/**
 * The words with `plan` (from `planRetime` or `planStretch`) applied for the words `ids`. A neighbour in the plan only
 * has its shared edge moved: it is not touched, so it keeps its unsure, logprob and added.
 */
export function planned(words: readonly Word[], ids: readonly string[], plan: RetimePlan): Word[] {
  const by = new Map(plan.map((c) => [c.id, c]));
  const out = words.map((w) => {
    const c = by.get(w.id);
    if (!c) return w;
    return ids.includes(w.id) ? touchPlaced(w, { start: c.start, end: c.end }) : { ...w, start: c.start, end: c.end };
  });
  return sortByStart(out);
}

/** The doc with `plan` applied as `planned` says; the same doc for an empty plan. */
const applyPlan = (doc: Doc, ids: readonly string[], plan: RetimePlan): Doc => (plan.length === 0 ? doc : { ...doc, words: planned(doc.words, ids, plan) });

/** Moves word `id` so it starts at `start`, keeping its length (clamped as `planRetime` says). */
export const moveWord = (doc: Doc, id: string, start: number, duration: number): Doc =>
  applyPlan(doc, [id], planRetime(doc.words, id, RETIME.MOVE, start, duration));

/** Sets one edge of word `id` to `t` (clamped as `planRetime` says). */
export const setEdge = (doc: Doc, id: string, edge: Edge, t: number, duration: number): Doc =>
  applyPlan(doc, [id], planRetime(doc.words, id, edge, t, duration));

// Stretching: several words of one Speaker scaled together around one end, for the drag of a
// selection's outer edge and the nudge of its end. Fireshare's editor has none of this.

/**
 * The words `ids` in time order when they can be stretched together: two or more, all of one Speaker,
 * with none of that Speaker's other words between them. Else why not.
 */
export function stretchGroup(words: readonly Word[], ids: readonly string[]): readonly Word[] | "too few" | "several Speakers" | "word between" {
  const group = sortByStart(words.filter((w) => ids.includes(w.id)));
  if (group.length < 2) return "too few";
  const { speaker } = group[0];
  if (group.some((w) => w.speaker !== speaker)) return "several Speakers";
  const mine = sortByStart(words.filter((w) => w.speaker === speaker));
  return mine.indexOf(group[group.length - 1]) - mine.indexOf(group[0]) === group.length - 1 ? group : "word between";
}

/**
 * The words that `edge` of word `id` retimes while the words `selected` are selected: all of them, in
 * time order, when they can be stretched together and it is their outer edge; else the word alone.
 */
export function wordsOnEdge(words: readonly Word[], selected: readonly string[], id: string, edge: Edge): string[] {
  const group = stretchGroup(words, selected);
  if (typeof group === "string" || group[edge === RETIME.START ? 0 : group.length - 1].id !== id) return [id];
  return group.map((w) => w.id);
}

/**
 * What dragging the outer `edge` of the words `ids` to second `t` changes: the words in time order, then
 * a touching neighbour that gave way; [] when nothing changes. One word is retimed as `planRetime` says.
 * Several, if they can be stretched (`stretchGroup`), have all their times, pauses included, scaled
 * around the opposite end, which stays where it is. The limits are those of a single edge: not past the
 * Speaker's neighbouring word (one closer than 10 ms gives way, down to its minimum length), 0 or
 * `duration`, and no word gets shorter than 20 ms (one that already is doesn't shrink).
 *
 * In a run of nudges `words` still have the selected words as they were before it, and `now` is where
 * the edge got to: whether the neighbour gives way depends on that.
 */
export function planStretch(words: readonly Word[], ids: readonly string[], edge: Edge, t: number, duration: number, now?: number): RetimePlan {
  if (ids.length === 1) return planRetime(words, ids[0], edge, t, duration);
  const group = stretchGroup(words, ids);
  if (typeof group === "string") return [];
  const [first, last] = [group[0], group[group.length - 1]];
  const mine = sortByStart(words.filter((w) => w.speaker === first.speaker));
  const atStart = edge === RETIME.START;
  const [fixed, from] = atStart ? [last.end, first.start] : [first.start, last.end];
  if (fixed === from) return [];
  const lengths = group.map((w) => w.end - w.start).filter((len) => len > 0);
  const smallest = Math.min(1, Math.max(0, ...lengths.map((len) => MIN_WORD_S / len)));
  // To the full ms on the side of the longer words, so that rounding takes none of them under the minimum.
  const shortest = smallest === 1 ? from : fixed + (Math.ceil(Math.abs(from - fixed) * smallest * 1000 - 1e-6) / 1000) * (atStart ? -1 : 1);
  const other = mine[mine.indexOf(atStart ? first : last) + (atStart ? -1 : 1)] as Word | undefined;
  const limit = edgeLimit(other, edge, now ?? from, duration);
  const to = roundS(atStart ? Math.max(Math.min(from, limit), Math.min(shortest, t)) : Math.min(Math.max(from, limit), Math.max(shortest, t)));
  if (to === roundS(from)) return [];
  const scale = (to - fixed) / (from - fixed);
  // The same rounding for every time keeps the order. The nudge up settles halves that a float missed.
  const scaled = (at: number) => (at === fixed ? at : at === from ? to : roundS(fixed + (at - fixed) * scale + 1e-9));
  const out: RetimePlan = group.map((w) => ({ id: w.id, start: scaled(w.start), end: scaled(w.end) }));
  return [...out, ...givenWay(other, edge, to)];
}

/** Drags the outer `edge` of words `ids` to `t` (as `planStretch` says): they count as placed by a person, the neighbour that gave way doesn't. */
export const stretchWords = (doc: Doc, ids: readonly string[], edge: Edge, t: number, duration: number): Doc =>
  applyPlan(doc, ids, planStretch(doc.words, ids, edge, t, duration));

// Moving a group of words at once, for the nudge keys and the lane's drag: every word shifts by the
// same seconds and keeps its relative timing, so the group is clamped as one.

/**
 * The shift nearest `dt` at which every word in `ids` lies inside the free space of its target
 * Speaker's own (unmoved) words and inside 0..`duration`; null when there is none. `label` is the
 * Speaker all the words go to, or null to keep each word's own. A word that stays with its Speaker
 * does not jump over that Speaker's other words; a word that changes Speaker may land in any gap.
 */
export function planGroupMove(words: readonly Word[], ids: readonly string[], dt: number, label: string | null, duration: number): number | null {
  const moving = words.filter((w) => ids.includes(w.id));
  if (moving.length === 0) return null;
  let feasible: [number, number][] = [[-Infinity, Infinity]];
  for (const w of moving) {
    const target = label ?? w.speaker;
    const len = w.end - w.start;
    let gaps = speakerGaps(words, target, duration, ids);
    if (target === w.speaker) {
      const own = gaps.filter((g) => g.lo <= mid(w) && mid(w) <= g.hi);
      if (own.length > 0) gaps = own;
    }
    const mine = gaps.filter((g) => roundS(g.hi - g.lo) >= roundS(len)).map((g) => [roundS(g.lo - w.start), roundS(g.hi - w.end)] as const);
    const next: [number, number][] = [];
    for (const [a, b] of feasible)
      for (const [c, d] of mine) {
        const lo = Math.max(a, c);
        const hi = Math.min(b, d);
        if (lo <= hi) next.push([lo, hi]);
      }
    feasible = next;
    if (feasible.length === 0) return null;
  }
  let best: number | null = null;
  for (const [lo, hi] of feasible) {
    const c = Math.max(lo, Math.min(hi, dt));
    if (best === null || Math.abs(c - dt) < Math.abs(best - dt)) best = c;
  }
  return roundS(best as number);
}

/**
 * Moves words `ids` by `dt` seconds (clamped as `planGroupMove` says) and, when `label` is given, to
 * that Speaker (a new label makes a new Speaker). Moved words are touched and no longer `added`. The
 * same doc comes back when nothing would change, when there is no room (`onNoRoom`), or when the
 * words would overlap each other on the target Speaker (`onClash`, as the relabels do).
 */
export function moveGroup(
  doc: Doc,
  ids: readonly string[],
  dt: number,
  label: string | null,
  duration: number,
  { onClash, onNoRoom }: { onClash?: OnClash; onNoRoom?: () => void } = {},
): Doc {
  const moving = doc.words.filter((w) => ids.includes(w.id));
  if (moving.length === 0) return doc;
  const shift = planGroupMove(doc.words, ids, dt, label, duration);
  if (shift === null) {
    onNoRoom?.();
    return doc;
  }
  if (shift === 0 && !moving.some((w) => label !== null && w.speaker !== label)) return doc;
  const words = sortByStart(
    doc.words.map((w) =>
      ids.includes(w.id) ? touchPlaced(w, { start: roundS(w.start + shift), end: roundS(w.end + shift), speaker: label ?? w.speaker }) : w,
    ),
  );
  const clash = newClash(doc.words, words);
  if (clash) {
    onClash?.(clash);
    return doc;
  }
  return label === null ? { ...doc, words } : withLabel({ ...doc, words }, label);
}

/** The trailing number of a Speaker label (`speaker_2` is 2); -1 for a label without one. */
export const labelNumber = (l: string) => {
  const m = /(\d+)$/.exec(l);
  return m ? Number(m[1]) : -1;
};
/**
 * The Speaker of the Mic Track, whom Fireshare labels like this and every other `speaker_<n>`. It is the first
 * Speaker, and `speaker_0` isn't handed out next to it: the others are `speaker_1` and on, as in Fireshare's editor.
 */
export const MIC_LABEL = "mic";

const micFirst = (l: string) => (l === MIC_LABEL ? 0 : 1);
const byLabel = (a: string, b: string) => micFirst(a) - micFirst(b) || labelNumber(a) - labelNumber(b) || (a < b ? -1 : a > b ? 1 : 0);

/** The doc's Speakers in label order: every word label plus every key of `persons`, as the server counts them. */
export function speakerLabels(doc: Doc): string[] {
  return [...new Set([...doc.words.map((w) => w.speaker), ...Object.keys(doc.persons)])].sort(byLabel);
}

// Speaker ops. A Speaker is a label: every word label plus every key of `persons` (a Speaker with
// no words, e.g. one just added, is kept by a `null` Person), as the server counts them.

/**
 * Several words relabelled at once, as one edit: `{wordId: label}`. Relabelled words are touched.
 * Refused (the same doc comes back) when a Speaker's words would overlap; `onClash` then gets the
 * first new clash.
 */
function relabel(doc: Doc, changes: Record<string, string>, onClash?: OnClash): Doc {
  const moves = (w: Word) => changes[w.id] !== undefined && changes[w.id] !== w.speaker;
  if (!doc.words.some(moves)) return doc;
  const words = doc.words.map((w) => (moves(w) ? touch(w, { speaker: changes[w.id] }) : w));
  const clash = newClash(doc.words, words);
  if (clash) {
    onClash?.(clash);
    return doc;
  }
  return { ...doc, words };
}

/** Moves words `ids` to Speaker `label` (1–9). */
export const moveWords = (doc: Doc, ids: readonly string[], label: string, onClash?: OnClash): Doc =>
  relabel(doc, Object.fromEntries(ids.map((id) => [id, label])), onClash);

/** Whether moving words `ids` to Speaker `label` would be refused because its words would overlap. */
export function wouldClash(doc: Doc, ids: readonly string[], label: string): boolean {
  let clash = false;
  moveWords(doc, ids, label, () => (clash = true));
  return clash;
}

/** The label a new Speaker gets: one past every label the doc has or the clip had. */
export function nextLabel(doc: Doc): string {
  const labels = [...doc.known, ...speakerLabels(doc)];
  return `speaker_${Math.max(labels.includes(MIC_LABEL) ? 0 : -1, ...labels.map(labelNumber)) + 1}`;
}

const withLabel = (doc: Doc, label: string): Doc => ({ ...doc, known: [...new Set([...doc.known, label])] });

/** A new Speaker with no words yet, for a voice Scribe missed (words are moved to it with 1–9). */
export function addSpeaker(doc: Doc): Doc {
  const label = nextLabel(doc);
  return withLabel({ ...doc, persons: { ...doc.persons, [label]: null } }, label);
}

/** Splits words `ids` off into a new Speaker (N): no Person, no suggestion. */
export function splitWords(doc: Doc, ids: readonly string[], onClash?: OnClash): Doc {
  if (ids.length === 0) return doc;
  const label = nextLabel(doc);
  const next = moveWords(doc, ids, label, onClash);
  return next === doc ? doc : withLabel(next, label);
}

/** A run of words of one Speaker. */
export type Turn = { speaker: string; start: number; end: number; words: Word[] };

export type Persons = Doc["persons"];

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

/** `doc` with `persons`. A name for the Recorder takes back that theirs was cleared. */
const withPersons = (doc: Doc, persons: Persons): Doc => ({ ...doc, persons, ...(persons[MIC_LABEL] != null && doc.recorderCleared ? { recorderCleared: false } : {}) });

function samePersons(a: Persons, b: Persons): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && a[k] === b[k]);
}

/** Names Speaker `label` as Person `personId`, or makes it anonymous with `null`. */
export function setPerson(doc: Doc, label: string, personId: number | null): Doc {
  const persons = named(doc, doc.persons, label, personId);
  if (samePersons(persons, doc.persons)) return doc;
  return label === MIC_LABEL && personId === null ? { ...doc, persons, recorderCleared: true } : withPersons(doc, persons);
}

/**
 * Merges Speaker `from` into `into`: all of `from`'s words go to `into`, `from` is gone, and `into`
 * is Person `keepPersonId` (the one the reviewer picked to stay; `null`: anonymous).
 */
export function mergeSpeakers(doc: Doc, from: string, into: string, keepPersonId: number | null, onClash?: OnClash): Doc {
  if (from === into) return doc;
  const ids = doc.words.filter((w) => w.speaker === from).map((w) => w.id);
  const moved = moveWords(doc, ids, into, onClash);
  if (ids.length > 0 && moved === doc) return doc;
  const rest = { ...moved.persons };
  delete rest[from];
  return withPersons(moved, named(moved, rest, into, keepPersonId));
}

/** The Persons that Speaker `from` merged into `into` could be, `into`'s first. Two: someone has to say which one stays. */
export function personsToKeep(doc: Doc, from: string, into: string): number[] {
  const persons = [doc.persons[into], doc.persons[from]].filter((id) => id != null);
  return [...new Set(persons)];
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
  return persons === doc.persons ? doc : withPersons(doc, persons);
}

const mid = (w: Word) => (w.start + w.end) / 2;

/**
 * The editor's selection: a time range `a`..`b` (seconds, `a <= b`) on the lane. With `id` it is one
 * word, with `ids` exactly those words; otherwise the words whose middle lies in it.
 */
export type Range = { a: number; b: number; id?: string; ids?: readonly string[] };

/** The selection of one word. It names the word, so a zero-length neighbour on its edge is not part of it. */
export const wordRange = (w: Pick<Word, "id" | "start" | "end">): Range => ({ a: w.start, b: w.end, id: w.id });

/** Ids of the selected words: those a `wordRange` or `idsRange` names (still there), else those whose middle lies in the range. */
export function selectedIds(words: readonly Word[], range: Range | null): Set<string> {
  if (!range) return new Set();
  const { ids, id } = range;
  if (ids) return new Set(words.filter((w) => ids.includes(w.id)).map((w) => w.id));
  if (id !== undefined) return new Set(words.filter((w) => w.id === id).map((w) => w.id));
  return new Set(words.filter((w) => mid(w) >= range.a && mid(w) <= range.b).map((w) => w.id));
}

/** The time the words `ws` cover: the earliest start to the latest end. */
export const spanOf = (ws: readonly Pick<Word, "start" | "end">[]): { start: number; end: number } => ({
  start: Math.min(...ws.map((w) => w.start)),
  end: Math.max(...ws.map((w) => w.end)),
});

/**
 * The word after (`dir` 1) or before (−1) `from`: a word's id (the next one in the list) or a time
 * (the first word starting after it, or the last starting before it). `null` at the ends.
 */
export function neighbourWord(words: readonly Word[], from: string | number, dir: 1 | -1): Word | null {
  if (typeof from === "string") return words[words.findIndex((w) => w.id === from) + dir] ?? null;
  const hit = dir === 1 ? words.find((w) => w.start > from) : [...words].reverse().find((w) => w.start < from);
  return hit ?? null;
}

/** A selection of exactly the words `ids` (a rectangle, Shift+clicks, a turn), spanning their times; null when none is there. */
export function idsRange(words: readonly Word[], ids: readonly string[]): Range | null {
  const ws = words.filter((w) => ids.includes(w.id));
  return ws.length === 0 ? null : naming(ws);
}

/** The range that names the words `ws`, spanning their times. */
const naming = (ws: readonly Pick<Word, "id" | "start" | "end">[]): Range => {
  const { start, end } = spanOf(ws);
  return { a: start, b: end, ids: ws.map((w) => w.id) };
};

/** The selection of exactly the words `ws` (in time order): one word is a `wordRange`, several name them all. */
export const rangeOf = (ws: readonly Pick<Word, "id" | "start" | "end">[]): Range => (ws.length === 1 ? wordRange(ws[0]) : naming(ws));

/** The selection of words `ids` after they all moved `shift` s: one word is a `wordRange`, several an `idsRange`; times to the millisecond. */
export function shiftedRange(words: readonly Word[], ids: readonly string[], shift: number): Range {
  const moved = words.filter((w) => ids.includes(w.id)).map((w) => ({ ...w, start: roundS(w.start + shift), end: roundS(w.end + shift) }));
  return rangeOf(moved);
}

/** Shift+click: the selection with word `w` added, or taken out when it is in it already; null when that empties it. */
export function toggleWord(words: readonly Word[], range: Range | null, w: Word): Range | null {
  const ids = selectedIds(words, range);
  if (ids.has(w.id)) ids.delete(w.id);
  else ids.add(w.id);
  return idsRange(words, [...ids]);
}

/**
 * The words a drag across the Transcript panel from word index `i` to `j` selects: those between, of
 * the Speaker the drag started on (another Speaker's Crosstalk words in between are not part of it).
 */
export const speakerSpan = (words: readonly Word[], i: number, j: number): Word[] =>
  words.slice(Math.min(i, j), Math.max(i, j) + 1).filter((w) => w.speaker === words[i].speaker);

/**
 * A dragged boundary between neighbouring turns `before` and `after` (from `buildTurns`) dropped at
 * second `at`: their words centred before it go to `before`'s Speaker, the rest to `after`'s.
 */
export function moveBoundary(doc: Doc, before: Turn, after: Turn, at: number, onClash?: OnClash): Doc {
  const changes: Record<string, string> = {};
  for (const w of [...before.words, ...after.words]) changes[w.id] = mid(w) < at ? before.speaker : after.speaker;
  return relabel(doc, changes, onClash);
}

/** The server's `scribe.TURN_GAP_S`: a longer pause within one Speaker starts a turn. */
const TURN_GAP_S = 2.0;

/**
 * Turns rebuilt from the words, ordered by start; they may overlap (Crosstalk). The server's
 * `group_turns` rule (shared fixture `turn_cases.json`): a word joins its Speaker's latest turn
 * when the pause is at most `TURN_GAP_S` and no other Speaker's word lies wholly in that pause;
 * another Speaker talking over the turn does not end it.
 */
export function buildTurns(words: readonly Word[]): Turn[] {
  const turns: Turn[] = [];
  const latest = new Map<string, Turn>();
  const sorted = sortByStart(words);
  for (const w of sorted) {
    const t = latest.get(w.speaker);
    const split = t !== undefined && sorted.some((u) => u.speaker !== w.speaker && u.start >= t.end && u.end <= w.start);
    if (t && !split && w.start - t.end <= TURN_GAP_S) {
      t.words.push(w);
      t.end = Math.max(t.end, w.end);
    } else {
      const nt = { speaker: w.speaker, start: w.start, end: w.end, words: [w] };
      turns.push(nt);
      latest.set(w.speaker, nt);
    }
  }
  return turns;
}

/** A draggable line between turn `i` (`a`) and the next (`b`), at second `at`. */
export type TurnBoundary = { i: number; a: Turn; b: Turn; at: number };

/**
 * The draggable lines between turns (from `buildTurns`): one for each pair of consecutive turns of
 * different Speakers that do not overlap, `at` the middle of the pause between them.
 */
export const turnBoundaries = (turns: readonly Turn[]): TurnBoundary[] =>
  turns.slice(0, -1).flatMap((a, i) => {
    const b = turns[i + 1];
    return a.speaker !== b.speaker && a.end <= b.start ? [{ i, a, b, at: (a.end + b.start) / 2 }] : [];
  });

/**
 * For each turn (from `buildTurns`), the index of the closest earlier turn it overlaps in time, or
 * −1. The panel indents such a line and labels it "over ‹name›".
 */
export const overlapIndexes = (turns: readonly Turn[]): number[] =>
  turns.map((tu, k) => {
    for (let j = k - 1; j >= 0; j--) if (turns[j].end > tu.start) return j;
    return -1;
  });

/**
 * Session undo/redo: the docs before each edit made since the editor opened (`history`), and the docs
 * an undo took away (`future`, cleared by any new edit). Nothing is kept server-side; an undo or redo
 * is saved like any edit. `merge` is the key and time of the last keyed edit (ported from Fireshare
 * e0b3d6d9, spec #73 merge).
 */
export type Session = { doc: Doc; history: Doc[]; future: Doc[]; merge?: { key: string; at: number } };

export const startSession = (doc: Doc): Session => ({ doc, history: [], future: [] });

/** Edits with the same merge key closer together than this are one undo step (nudges by key repeat). */
const MERGE_MS = 1000;

/**
 * The session after an edit produced `next` (no step when the edit changed nothing). With a
 * `mergeKey`, an edit with the same key within a second of the last keyed one joins its step. `at` is
 * the time of the edit (injectable for tests).
 */
export const record = (session: Session, next: Doc, mergeKey?: string, at: number = Date.now()): Session => {
  if (next === session.doc) return session;
  const merge = mergeKey === undefined ? undefined : { key: mergeKey, at };
  const m = session.merge;
  if (merge && m && m.key === merge.key && merge.at - m.at <= MERGE_MS && session.history.length)
    return { ...session, doc: next, future: [], merge };
  return { doc: next, history: [...session.history, session.doc], future: [], ...(merge ? { merge } : {}) };
};

export const canUndo = (session: Session) => session.history.length > 0;

export const undo = (session: Session): Session =>
  canUndo(session)
    ? { doc: session.history[session.history.length - 1], history: session.history.slice(0, -1), future: [...session.future, session.doc] }
    : session;

export const canRedo = (session: Session) => session.future.length > 0;

export const redo = (session: Session): Session =>
  canRedo(session)
    ? { doc: session.future[session.future.length - 1], history: [...session.history, session.doc], future: session.future.slice(0, -1) }
    : session;

// Names on the save that starts a Correction. A Speaker named on a clip without one has no revision to
// check, so Fireshare keeps the name of every Speaker the save leaves out (`firstSave`, `adoptPersons`
// and `adoptSession` of its web editor, v1.19.0).

/**
 * What the save that starts a Correction says about Persons: every name, with a cleared one stated as
 * `null`, and in `untouched` the Speakers whose name the editor did not change, which a Fireshare that
 * keeps revisions is not told. `base`: the names as the editor last knew Fireshare to have them.
 */
export function firstSave(body: SaveBody, base: Persons): { persons: Persons; untouched: string[] } {
  const persons = { ...body.persons };
  const untouched: string[] = [];
  for (const [label, personId] of Object.entries(base)) {
    if (personId === null || !body.words.some((w) => w.speaker === label)) continue;
    if (persons[label] === personId) untouched.push(label);
    else persons[label] ??= null;
  }
  return { persons, untouched };
}

/**
 * A save of a Transcript made from the Tracks, as far as it is about a Recorder without words, who
 * is in the Correction only if the save mentions them. A name the editor knows goes along; `null`
 * says that it was cleared, while Fireshare still has it by `base`; else they are left out. With
 * words, `body` is returned as it is.
 */
export function wordlessRecorder(body: SaveBody, base: Persons): SaveBody {
  if (body.words.some((w) => w.speaker === MIC_LABEL) || body.persons[MIC_LABEL] != null) return body;
  const persons = { ...body.persons };
  if (body.recorderCleared && base[MIC_LABEL] != null) persons[MIC_LABEL] = null;
  else delete persons[MIC_LABEL];
  return { ...body, persons };
}

/**
 * A save that extends a Correction of a Transcript made from the Tracks. Its `mic` is the clip's
 * Recorder, whom Fireshare works out itself, and naming it corrects that: it is left out unless the
 * editor changed it against `base`, and stated as `null` once cleared (`wordlessRecorder` without words).
 */
export function laterSave(body: SaveBody, base: Persons): SaveBody {
  if (!body.words.some((w) => w.speaker === MIC_LABEL)) return wordlessRecorder(body, base);
  const persons = { ...body.persons };
  const now = persons[MIC_LABEL] ?? null;
  if (now === (base[MIC_LABEL] ?? null)) delete persons[MIC_LABEL];
  else persons[MIC_LABEL] = now;
  return { ...body, persons };
}

/** `persons` with the names Fireshare kept, wherever the editor changed nothing against `base`. */
export function adoptPersons(persons: Persons, base: Persons, kept: Persons): Persons {
  const out = { ...persons };
  for (const [label, personId] of Object.entries(kept)) {
    if ((persons[label] ?? null) !== (base[label] ?? null)) continue;
    if (personId === null) delete out[label];
    else out[label] = personId;
  }
  return out;
}

/** The same for every doc of the session, so that undo does not take a kept name away. */
export function adoptSession(session: Session, adopt: (persons: Persons) => Persons): Session {
  const doc = (d: Doc): Doc => withPersons(d, adopt(d.persons));
  return { ...session, doc: doc(session.doc), history: session.history.map(doc), future: session.future.map(doc) };
}

/** A word stops being current this long after it ended (silence). */
const HIGHLIGHT_GRACE_S = 1;

/**
 * Ids of every word being spoken at second `t`, earliest first: per Speaker the last word that has
 * started, until `HIGHLIGHT_GRACE_S` after it ended. Empty before the first word and in silence.
 */
export function currentWordIds(words: readonly Word[], t: number): string[] {
  const latest = new Map<string, Word>();
  for (const w of words) {
    const seen = latest.get(w.speaker);
    if (w.start <= t && (!seen || w.start >= seen.start)) latest.set(w.speaker, w);
  }
  return sortByStart([...latest.values()].filter((w) => t <= w.end + HIGHLIGHT_GRACE_S)).map((w) => w.id);
}

/** The word at second `t`, else the one nearest to it; of several (Crosstalk, or one ending where the next starts) the last to start. */
export function wordNear(words: readonly Word[], t: number): Word | null {
  let best: Word | null = null;
  let distance = Infinity;
  for (const w of words) {
    const d = Math.max(0, w.start - t, t - w.end);
    if (d > distance || (best && d === distance && w.start < best.start)) continue;
    best = w;
    distance = d;
  }
  return best;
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
