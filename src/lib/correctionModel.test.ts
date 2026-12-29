import { describe, expect, it } from "vitest";
import type { ClipTranscript } from "../bindings";
// Fireshare's shared turn-rule fixture (app/server/tests/fixtures/turn_cases.json at Fireshare
// e0b3d6d9, the spec #73 merge; main e982b5ff), also run by its server's group_turns and its
// editor's buildTurns. Updated by hand when Fireshare changes the rule.
import turnCases from "./fixtures/turn_cases.json";
import {
  acceptAll,
  addSpeaker,
  adoptPersons,
  adoptSession,
  buildTurns,
  canRedo,
  canUndo,
  clashMessage,
  currentWordIds,
  defaultSpan,
  deleteWords,
  drawSpan,
  drawWord,
  editWord,
  firstClash,
  firstSave,
  insertLine,
  freeGap,
  fromTranscript,
  idsRange,
  insertAfter,
  insertAfterSpan,
  isAddedInEditor,
  mergeSpeakers,
  personsToKeep,
  moveBoundary,
  moveGroup,
  moveWord,
  moveWords,
  nextLabel,
  nextWordId,
  overlapIndexes,
  planGroupMove,
  planRetime,
  planStretch,
  RETIME,
  record,
  redo,
  saveRoute,
  selectedIds,
  setEdge,
  setPerson,
  speakerLabels,
  naturalLength,
  neighbourWord,
  speakerSpan,
  spanOf,
  splitWords,
  stretchGroup,
  stretchWords,
  textOnBlur,
  startSession,
  suggestionFor,
  suggestionsOf,
  toggleWord,
  toSave,
  typedRange,
  trimSelfOverlaps,
  wordsOnEdge,
  turnBoundaries,
  undo,
  unsureWord,
  wordNear,
  wordRange,
  wouldClash,
  type Clash,
  type Doc,
  type Turn,
  type Word,
} from "./correctionModel";

// The transcript of a Clip Context: words carry logprob, unsure words are flagged.
const transcript: ClipTranscript = {
  language: "de",
  speakers: [
    { label: "speaker_0", status: "confirmed", name: "Ana", personId: 3, score: null, hasVoice: true },
    { label: "speaker_1", status: "suggested", name: "Ben", personId: 4, score: 0.8, hasVoice: true },
  ],
  words: [
    { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1, unsure: false },
    { text: "wrld", start: 0.6, end: 1, speaker: "speaker_0", logprob: -2, unsure: true },
    { text: "hi", start: 3, end: 3.4, speaker: "speaker_1", logprob: -0.2, unsure: false },
  ],
  fromTracks: false,
  correction: null,
  transcription: null,
};

const doc = fromTranscript(transcript);
const texts = (d: Doc) => d.words.map((w) => w.text);
const lastOf = <T,>(list: T[]) => list[list.length - 1];
const ms = (t: number) => Math.round(t * 1000) / 1000;

describe("fromTranscript / toSave", () => {
  it("saves an untouched Transcript as it came, with confirmed Persons only", () => {
    expect(toSave(doc)).toEqual({
      words: [
        { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 },
        { text: "wrld", start: 0.6, end: 1, speaker: "speaker_0", logprob: -2 },
        { text: "hi", start: 3, end: 3.4, speaker: "speaker_1", logprob: -0.2 },
      ],
      persons: { speaker_0: 3 },
    });
  });
  it("keeps a Speaker without words by a null Person, as the server lists it", () => {
    const d = fromTranscript({ ...transcript, speakers: [...transcript.speakers, { label: "speaker_2", status: "anonymous", name: null, personId: null, score: null, hasVoice: false }] });
    expect(speakerLabels(d)).toEqual(["speaker_0", "speaker_1", "speaker_2"]);
    expect(toSave(d).persons).toEqual({ speaker_0: 3, speaker_2: null });
  });
  it("is empty for a clip with no Transcript", () => {
    expect(toSave(fromTranscript(null))).toEqual({ words: [], persons: {} });
  });
});

describe("editWord", () => {
  it("changes the text, keeps the timing and drops logprob, so the word is no longer unsure", () => {
    const d = editWord(doc, "w1", "world");
    expect(d.words[1]).toMatchObject({ text: "world", start: 0.6, end: 1, speaker: "speaker_0", unsure: false });
    expect(toSave(d).words[1]).toEqual({ text: "world", start: 0.6, end: 1, speaker: "speaker_0", logprob: null });
    expect(toSave(d).words[0].logprob).toBe(-0.1);
  });
  it("leaves a sure word alone when the text is unchanged", () => {
    expect(editWord(doc, "w0", " hello ")).toBe(doc);
  });
  it("confirms an unsure word saved unchanged: it is touched, so never unsure again", () => {
    const d = editWord(doc, "w1", "wrld");
    expect(d.words[1]).toMatchObject({ text: "wrld", unsure: false });
    expect(toSave(d).words[1].logprob).toBeNull();
  });
  it("deletes the word when the text is empty", () => {
    expect(texts(editWord(doc, "w1", "  "))).toEqual(["hello", "hi"]);
  });
  it("puts several words in the old one's place, by how long they take to say, not over the whole gap", () => {
    const d = editWord(doc, "w1", "world and more");
    expect(toSave(d).words).toEqual([
      { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 },
      { text: "world", start: 0.6, end: 0.821, speaker: "speaker_0", logprob: null },
      { text: "and", start: 0.821, end: 0.978, speaker: "speaker_0", logprob: null },
      { text: "more", start: 0.978, end: 1.23, speaker: "speaker_0", logprob: null },
      { text: "hi", start: 3, end: 3.4, speaker: "speaker_1", logprob: -0.2 },
    ]);
    expect(d.words.filter((w) => w.unsure)).toEqual([]);
    expect(new Set(d.words.map((w) => w.id)).size).toBe(5);
  });
  it("does the same with the last word", () => {
    const d = editWord(doc, "w2", "hi there");
    expect(toSave(d).words.slice(2)).toEqual([
      { text: "hi", start: 3, end: 3.126, speaker: "speaker_1", logprob: null },
      { text: "there", start: 3.126, end: 3.41, speaker: "speaker_1", logprob: null },
    ]);
  });
  it("makes no difference between keeping the old word as the first and typing another", () => {
    const spans = (text: string) => editWord(doc, "w0", text).words.map((w) => [w.start, w.end]);
    expect(spans("hello there")).toEqual(spans("hallo there"));
    expect(spans("hello there").slice(0, 2)).toEqual([[0, 0.284], [0.284, 0.567]]);
  });
  it("gives every inserted word an id of its own, also over several edits", () => {
    const d = editWord(editWord(doc, "w0", "hello there"), "w2", "hi you");
    expect(new Set(d.words.map((w) => w.id)).size).toBe(d.words.length);
  });
  it("changes nothing for a word that is gone", () => {
    expect(editWord(doc, "w9", "x")).toBe(doc);
  });
  const two = (a: [number, number], b: [number, number]) =>
    fromTranscript({
      ...transcript,
      words: [
        { text: "a", start: a[0], end: a[1], speaker: "speaker_0", logprob: null, unsure: false },
        { text: "b", start: b[0], end: b[1], speaker: "speaker_0", logprob: null, unsure: false },
      ],
    });
  it("shares the old word's span when it is long enough", () => {
    const d = editWord(two([0, 1], [1.05, 2]), "w0", "x y z");
    expect(toSave(d).words.map((w) => [w.text, w.start, w.end])).toEqual([
      ["x", 0, 0.333],
      ["y", 0.333, 0.667],
      ["z", 0.667, 1],
      ["b", 1.05, 2],
    ]);
  });
  it("never makes an added word zero-length", () => {
    for (const d0 of [two([0, 1], [1, 2]), two([0, 1], [1.02, 2]), doc]) {
      const d = editWord(d0, "w0", "p q r s");
      expect(d.words.filter((w) => w.added).length).toBe(4);
      for (const w of d.words) expect(w.end).toBeGreaterThan(w.start);
    }
  });
  it("floors added words at 20 ms next to a zero-length or tiny word, without overlap or reordering", () => {
    for (const [end, nextStart] of [
      [0, 0],
      [0.01, 0.01],
      [0.03, 0.03],
      [0, 5],
    ]) {
      const d = editWord(two([0, end], [nextStart, nextStart + 1]), "w0", "x y z");
      const added = d.words.filter((w) => w.added);
      expect(added).toHaveLength(3);
      for (const w of added) expect(ms(w.end - w.start)).toBeGreaterThanOrEqual(0.02);
      expect(texts(d).slice(0, 3)).toEqual(["x", "y", "z"]);
      for (let i = 1; i < d.words.length; i++) expect(d.words[i].start).toBeGreaterThanOrEqual(d.words[i - 1].end);
    }
  });
  it("flags all words typed over one as added, as the first one's length is a guess, too", () => {
    for (const [id, text] of [
      ["w0", "hello there"],
      ["w1", "world and more"],
      ["w2", "hi there"],
    ]) {
      const d = editWord(doc, id, text);
      expect(d.words.filter((w) => w.added).map((w) => w.text)).toEqual(text.split(" "));
    }
    expect(editWord(doc, "w1", "world").words[1].added).toBeUndefined();
  });
  it("leaves added out of the save body, and a loaded doc has none", () => {
    const d = editWord(doc, "w1", "world and more");
    for (const w of toSave(d).words) expect(w).not.toHaveProperty("added");
    expect(doc.words.some((w) => "added" in w)).toBe(false);
  });
});

describe("editWord typed extras with Crosstalk", () => {
  it("run over another Speaker's words, and stop at the next one of their own", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 0.1), cw("b1", "speaker_1", 0.2, 0.5), cw("a2", "speaker_0", 4, 5));
    const e = editWord(d, "a1", "ja mein mein ja");
    expect(lastOf(e.words.filter((x) => x.added))).toMatchObject({ text: "ja", start: 0.504, end: 0.63 });
    expect(at(e, "b1")).toBe(at(d, "b1"));
    const close = editWord(cdoc(...d.words.slice(0, 2), cw("a2", "speaker_0", 0.4, 5)), "a1", "ja mein mein ja");
    expect(lastOf(close.words.filter((x) => x.added))).toMatchObject({ text: "ja", start: 0.32, end: 0.4 });
    for (const x of [e, close]) expect(firstClash(x.words)).toBe(null);
  });
  it("don't clash even when a later-sorted word of another Speaker overlaps the edited one", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 0.5, 1.2), cw("a2", "speaker_0", 3, 4));
    expect(firstClash(editWord(d, "a1", "a1 x").words)).toBe(null);
  });
  it("shift only the same Speaker's later words when stretched, never another Speaker's", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 0.05), cw("a2", "speaker_0", 0.05, 1), cw("b1", "speaker_1", 0.052, 0.5));
    const e = editWord(d, "a1", "x y z");
    expect(e.words.find((w) => w.id === "b1")).toMatchObject({ start: 0.052, end: 0.5 });
    expect(firstClash(e.words)).toBe(null);
    expect(e.words.find((w) => w.id === "a2")!.start).toBeGreaterThan(0.05);
  });
  it("are inserted in start order", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 0.5, 1.5), cw("b2", "speaker_1", 3, 4));
    const e = editWord(d, "b1", "b1 x");
    expect(e.words.map((w) => w.text)).toEqual(["a1", "b1", "x", "b2"]);
    const starts = e.words.map((w) => w.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    const e2 = editWord(cdoc(cw("b0", "speaker_1", 0, 0.2), cw("a1", "speaker_0", 0.1, 3), cw("b1", "speaker_1", 2, 2.4)), "b0", "b0 x y");
    const s2 = e2.words.map((w) => w.start);
    expect(s2).toEqual([...s2].sort((a, b) => a - b));
  });
});

describe("buildTurns", () => {
  const w = (text: string, start: number, end: number, speaker: string) => ({ id: text, text, start, end, speaker, logprob: null, unsure: false });
  it("starts a turn on a Speaker change or a pause over 2 s, as the server does", () => {
    const turns = buildTurns([w("a", 0, 1, "s0"), w("b", 3, 3.5, "s0"), w("c", 5.6, 6, "s0"), w("d", 6, 7, "s1")]);
    expect(turns.map((t) => [t.speaker, t.start, t.end, t.words.map((x) => x.text).join(" ")])).toEqual([
      ["s0", 0, 3.5, "a b"],
      ["s0", 5.6, 6, "c"],
      ["s1", 6, 7, "d"],
    ]);
  });
  it.each(turnCases.map((c) => [c.name, c] as const))("turn fixture: %s", (_name, c) => {
    const words = c.words.map((x, i) => ({ id: `f${i}`, ...x, logprob: null, unsure: false }));
    expect(buildTurns(words).map((t) => ({ speaker: t.speaker, start: t.start, end: t.end, text: t.words.map((x) => x.text).join(" ") }))).toEqual(c.turns);
  });
  it("rebuilds turns after an edit, so a deleted turn disappears", () => {
    const d = editWord(doc, "w2", "");
    expect(buildTurns(d.words).map((t) => t.speaker)).toEqual(["speaker_0"]);
  });
});

describe("session undo", () => {
  it("undoes edits one at a time, back to the doc the session started from", () => {
    let s = startSession(doc);
    s = record(s, editWord(s.doc, "w1", "world"));
    s = record(s, editWord(s.doc, "w2", ""));
    expect(texts(s.doc)).toEqual(["hello", "world"]);
    s = undo(s);
    expect(texts(s.doc)).toEqual(["hello", "world", "hi"]);
    s = undo(s);
    expect(toSave(s.doc)).toEqual(toSave(doc));
    expect(canUndo(s)).toBe(false);
    expect(undo(s)).toBe(s);
  });
  it("records no step for an edit that changed nothing", () => {
    const s = startSession(doc);
    expect(record(s, editWord(s.doc, "w0", "hello"))).toBe(s);
    expect(canUndo(s)).toBe(false);
  });
});

describe("names on the save that starts a Correction", () => {
  // speaker_0 is named 3 in the transcript; speaker_1 is named 2 here; speaker_2 says nothing.
  const base = { speaker_0: 3, speaker_1: 2, speaker_2: null };
  const loaded = fromTranscript({
    ...transcript,
    speakers: [
      transcript.speakers[0],
      { ...transcript.speakers[1], status: "confirmed", personId: 2 },
      { label: "speaker_2", status: "anonymous", name: null, personId: null, score: null, hasVoice: true },
    ],
  });

  it("says which names the editor did not change, and states a cleared one", () => {
    expect(firstSave(toSave(loaded), loaded.persons)).toEqual({ persons: base, untouched: ["speaker_0", "speaker_1"] });
    const edited = setPerson(setPerson(loaded, "speaker_1", null), "speaker_0", 4);
    expect(firstSave(toSave(edited), loaded.persons)).toEqual({ persons: { speaker_0: 4, speaker_1: null, speaker_2: null }, untouched: [] });
  });

  it("states the name of a Speaker that has no words left", () => {
    const merged = mergeSpeakers(loaded, "speaker_1", "speaker_0", 3);
    expect(firstSave(toSave(merged), loaded.persons).untouched).toEqual(["speaker_0"]);
  });

  it("takes over the names Fireshare kept where the editor changed nothing", () => {
    const persons = { speaker_0: 3, speaker_1: 2 };
    expect(adoptPersons(persons, persons, { speaker_0: 5, speaker_1: null, speaker_3: 6 })).toEqual({ speaker_0: 5, speaker_3: 6 });
    expect(adoptPersons({ speaker_0: 4 }, persons, { speaker_0: 5, speaker_1: 6 })).toEqual({ speaker_0: 4 });
  });

  it("takes them over in the whole session, so that undo does not take a kept name away", () => {
    let s = record(startSession(loaded), editWord(loaded, "w0", "hey"));
    s = record(s, editWord(s.doc, "w1", "world"));
    s = undo(s);
    const adopted = adoptSession(s, (persons) => adoptPersons(persons, loaded.persons, { speaker_0: 5 }));
    for (const d of [adopted.doc, ...adopted.history, ...adopted.future]) expect(d.persons.speaker_0).toBe(5);
    expect(texts(undo(adopted).doc)).toEqual(texts(loaded));
  });
});

describe("currentWordIds", () => {
  it("is the last word that has started, until 1 s after it ends", () => {
    expect(currentWordIds(doc.words, -1)).toEqual([]);
    expect(currentWordIds(doc.words, 0.55)).toEqual(["w0"]);
    expect(currentWordIds(doc.words, 0.6)).toEqual(["w1"]);
    expect(currentWordIds(doc.words, 1.9)).toEqual(["w1"]);
    expect(currentWordIds(doc.words, 2.1)).toEqual([]);
    expect(currentWordIds(doc.words, 3.2)).toEqual(["w2"]);
  });
});

describe("wordNear (Z without a selection)", () => {
  const w = (id: string, speaker: string, start: number, end: number) => ({ id, speaker, start, end, text: id }) as Word;
  const words = [w("a", "s0", 1, 2), w("b", "s0", 2, 3), w("c", "s1", 2.5, 2.8), w("d", "s0", 6, 7)];
  const near = (t: number) => wordNear(words, t)?.id;

  it("is the word at the playhead, the later one where two touch or overlap", () => {
    expect([near(1.5), near(2), near(2.6), near(2.9)]).toEqual(["a", "b", "c", "b"]);
  });
  it("is the nearest one in silence, before the first word and after the last", () => {
    expect([near(4), near(5), near(0), near(60)]).toEqual(["b", "d", "a", "d"]);
  });
  it("is none without words", () => {
    expect(wordNear([], 1)).toBeNull();
  });
});

describe("unsureWord (J/K)", () => {
  const d = fromTranscript({
    ...transcript,
    words: [
      { text: "a", start: 0, end: 0.5, speaker: "speaker_0", logprob: -2, unsure: true },
      { text: "b", start: 1, end: 1.5, speaker: "speaker_0", logprob: -0.1, unsure: false },
      { text: "c", start: 2, end: 2.5, speaker: "speaker_0", logprob: -2, unsure: true },
    ],
  });
  it("finds the next and the previous unsure word from a time", () => {
    expect(unsureWord(d.words, 0, 1)?.text).toBe("c");
    expect(unsureWord(d.words, 1.2, -1)?.text).toBe("a");
    expect(unsureWord(d.words, 2, 1)).toBe(null);
    expect(unsureWord(d.words, 0, -1)).toBe(null);
  });
  it("skips a word once it was checked", () => {
    expect(unsureWord(editWord(d, "w2", "c").words, 0, 1)).toBe(null);
  });
});

describe("moveWords", () => {
  it("moves the words to the Speaker and drops their logprob, leaving the others alone", () => {
    const d = moveWords(doc, ["w1"], "speaker_1");
    expect(toSave(d).words).toEqual([
      { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 },
      { text: "wrld", start: 0.6, end: 1, speaker: "speaker_1", logprob: null },
      { text: "hi", start: 3, end: 3.4, speaker: "speaker_1", logprob: -0.2 },
    ]);
    expect(buildTurns(d.words).map((t) => t.speaker)).toEqual(["speaker_0", "speaker_1"]);
  });
  it("changes nothing when the words already belong to the Speaker", () => {
    expect(moveWords(doc, ["w0", "w1"], "speaker_0")).toBe(doc);
  });
});

describe("wouldClash", () => {
  // speaker_1 talks over speaker_0 at 0.4-0.8.
  const crosstalk = fromTranscript({ ...transcript, words: [...transcript.words, { text: "mm", start: 0.4, end: 0.8, speaker: "speaker_1", logprob: -0.1, unsure: false }] });
  it("is true when the move would make the Speaker's words overlap", () => {
    expect(wouldClash(crosstalk, ["w3"], "speaker_0")).toBe(true);
  });
  it("is false when there is room, or the words already belong to the Speaker", () => {
    expect(wouldClash(doc, ["w2"], "speaker_0")).toBe(false);
    expect(wouldClash(crosstalk, ["w0"], "speaker_0")).toBe(false);
  });
  it("leaves the doc alone", () => {
    const before = JSON.stringify(crosstalk);
    wouldClash(crosstalk, ["w3"], "speaker_0");
    expect(JSON.stringify(crosstalk)).toBe(before);
  });
});

describe("spanOf", () => {
  it("covers the earliest start to the latest end", () => {
    expect(spanOf(doc.words)).toEqual({ start: 0, end: 3.4 });
  });
});

describe("neighbourWord", () => {
  it("steps by id along the list, and is null at the ends", () => {
    expect(neighbourWord(doc.words, "w1", 1)?.id).toBe("w2");
    expect(neighbourWord(doc.words, "w1", -1)?.id).toBe("w0");
    expect(neighbourWord(doc.words, "w2", 1)).toBeNull();
  });
  it("finds the first word after, or the last before, a time", () => {
    expect(neighbourWord(doc.words, 0.6, 1)?.id).toBe("w2");
    expect(neighbourWord(doc.words, 0.6, -1)?.id).toBe("w0");
    expect(neighbourWord(doc.words, 0, -1)).toBeNull();
  });
});

describe("splitWords", () => {
  it("moves the words to a new Speaker with the next free label", () => {
    const d = splitWords(doc, ["w1"]);
    expect(toSave(d).words.map((w) => w.speaker)).toEqual(["speaker_0", "speaker_2", "speaker_1"]);
    expect(toSave(d).words[1].logprob).toBeNull();
    expect(speakerLabels(d)).toEqual(["speaker_0", "speaker_1", "speaker_2"]);
  });
  it("never reuses a label the clip had, even once its words are gone, so a new Speaker gets no old suggestion", () => {
    const d = splitWords(moveWords(doc, ["w2"], "speaker_0"), ["w0"]);
    expect(speakerLabels(d)).toEqual(["speaker_0", "speaker_2"]);
  });
  it("changes nothing without words", () => {
    expect(splitWords(doc, [])).toBe(doc);
  });
});

describe("moveBoundary", () => {
  const [a, b] = buildTurns(doc.words);
  it("moves the words between the boundary and where it was dropped to the other Speaker", () => {
    expect(toSave(moveBoundary(doc, a, b, 0.55)).words.map((w) => [w.text, w.speaker])).toEqual([
      ["hello", "speaker_0"],
      ["wrld", "speaker_1"],
      ["hi", "speaker_1"],
    ]);
    expect(toSave(moveBoundary(doc, a, b, 3.5)).words.map((w) => w.speaker)).toEqual(["speaker_0", "speaker_0", "speaker_0"]);
  });
  it("changes nothing when dropped between the same words", () => {
    expect(moveBoundary(doc, a, b, 2)).toBe(doc);
  });
});

describe("setPerson", () => {
  it("names a Speaker, changes its Person or clears it", () => {
    expect(toSave(setPerson(doc, "speaker_1", 4)).persons).toEqual({ speaker_0: 3, speaker_1: 4 });
    expect(toSave(setPerson(doc, "speaker_0", 5)).persons).toEqual({ speaker_0: 5 });
    expect(toSave(setPerson(doc, "speaker_0", null)).persons).toEqual({});
  });
  it("leaves the words alone", () => {
    expect(setPerson(doc, "speaker_1", 4).words).toBe(doc.words);
  });
  it("changes nothing when the Person is already set", () => {
    expect(setPerson(doc, "speaker_0", 3)).toBe(doc);
    expect(setPerson(doc, "speaker_1", null)).toBe(doc);
  });
});

describe("suggestions", () => {
  const sugg = suggestionsOf(transcript);
  const cy = { label: "speaker_2", status: "suggested", name: "Cy", personId: 5, score: 0.6, hasVoice: true } as const;
  const three = fromTranscript({ ...transcript, speakers: [...transcript.speakers, cy], words: [...transcript.words, { text: "yo", start: 5, end: 5.2, speaker: "speaker_2", logprob: null, unsure: false }] });
  const sugg3 = suggestionsOf({ ...transcript, speakers: [...transcript.speakers, cy] });

  it("are Fireshare's suggested Persons of unnamed Speakers, apart from the Correction", () => {
    expect(suggestionFor(doc, sugg, "speaker_1")).toEqual({ personId: 4, name: "Ben", score: 0.8 });
    expect(suggestionFor(doc, sugg, "speaker_0")).toBe(null);
    expect(toSave(doc).persons).toEqual({ speaker_0: 3 });
  });
  it("Accept names the Speaker as the suggested Person; the suggestion is then gone", () => {
    const d = setPerson(doc, "speaker_1", suggestionFor(doc, sugg, "speaker_1")!.personId);
    expect(toSave(d).persons).toEqual({ speaker_0: 3, speaker_1: 4 });
    expect(suggestionFor(d, sugg, "speaker_1")).toBe(null);
  });
  it("a Speaker named otherwise shows no suggestion", () => {
    expect(suggestionFor(setPerson(doc, "speaker_1", 9), sugg, "speaker_1")).toBe(null);
  });
  it("Accept all names every unnamed Speaker that has a suggestion, in one edit", () => {
    const d = acceptAll(setPerson(three, "speaker_0", null), sugg3);
    expect(toSave(d).persons).toEqual({ speaker_1: 4, speaker_2: 5 });
    expect(acceptAll(d, sugg3)).toBe(d);
  });
  it("a split-off Speaker has no suggestion", () => {
    expect(suggestionFor(splitWords(doc, ["w2"]), sugg, nextLabel(doc))).toBe(null);
  });
  it("none for a clip with no Transcript", () => {
    expect(suggestionsOf(null)).toEqual({});
  });
});

describe("addSpeaker", () => {
  it("adds a Speaker with no words, kept in the save by a null Person", () => {
    const d = addSpeaker(doc);
    expect(speakerLabels(d)).toEqual(["speaker_0", "speaker_1", "speaker_2"]);
    expect(toSave(d)).toEqual({ words: toSave(doc).words, persons: { speaker_0: 3, speaker_2: null } });
  });
  it("has no suggestion", () => {
    expect(suggestionFor(addSpeaker(doc), suggestionsOf(transcript), nextLabel(doc))).toBe(null);
  });
  it("takes words moved to it, and a Person", () => {
    const d = setPerson(moveWords(addSpeaker(doc), ["w2"], "speaker_2"), "speaker_2", 7);
    expect(toSave(d).words[2].speaker).toBe("speaker_2");
    expect(toSave(d).persons).toEqual({ speaker_0: 3, speaker_2: 7 });
  });
  it("never takes the label of a Speaker the clip had", () => {
    expect(speakerLabels(addSpeaker(addSpeaker(doc)))).toEqual(["speaker_0", "speaker_1", "speaker_2", "speaker_3"]);
  });
});

describe("personsToKeep (who a merged Speaker can be)", () => {
  it("is a question only when the two have different Persons, the one merged into first", () => {
    const both = setPerson(setPerson(doc, "speaker_0", 3), "speaker_1", 4);
    expect(personsToKeep(both, "speaker_1", "speaker_0")).toEqual([3, 4]);
    expect(personsToKeep(setPerson(both, "speaker_1", 3), "speaker_1", "speaker_0")).toEqual([3]);
  });
  it("is the only Person there is, whichever Speaker has it, or none", () => {
    const one = setPerson(setPerson(doc, "speaker_0", null), "speaker_1", 4);
    expect(personsToKeep(one, "speaker_1", "speaker_0")).toEqual([4]);
    expect(personsToKeep(one, "speaker_0", "speaker_1")).toEqual([4]);
    expect(personsToKeep(setPerson(one, "speaker_1", null), "speaker_1", "speaker_0")).toEqual([]);
  });
});

describe("mergeSpeakers", () => {
  const named = setPerson(doc, "speaker_1", 4);
  it("moves every word of one Speaker to the other, which keeps the Person picked", () => {
    const d = mergeSpeakers(named, "speaker_1", "speaker_0", 4);
    expect(toSave(d)).toEqual({
      words: [
        { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 },
        { text: "wrld", start: 0.6, end: 1, speaker: "speaker_0", logprob: -2 },
        { text: "hi", start: 3, end: 3.4, speaker: "speaker_0", logprob: null },
      ],
      persons: { speaker_0: 4 },
    });
    expect(speakerLabels(d)).toEqual(["speaker_0"]);
  });
  it("keeps the merged-into Speaker's Person when that is the one picked", () => {
    expect(toSave(mergeSpeakers(named, "speaker_1", "speaker_0", 3)).persons).toEqual({ speaker_0: 3 });
  });
  it("leaves the merged Speaker anonymous when no Person is picked", () => {
    expect(toSave(mergeSpeakers(named, "speaker_0", "speaker_1", null)).persons).toEqual({});
  });
  it("removes a Speaker that has no words", () => {
    const d = mergeSpeakers(addSpeaker(doc), "speaker_2", "speaker_1", null);
    expect(speakerLabels(d)).toEqual(["speaker_0", "speaker_1"]);
    expect(toSave(d).persons).toEqual({ speaker_0: 3 });
  });
  it("changes nothing when merged into itself", () => {
    expect(mergeSpeakers(doc, "speaker_0", "speaker_0", null)).toBe(doc);
  });
});

describe("saveRoute: names-only vs Correction-starting edits", () => {
  const sugg = suggestionsOf(transcript);
  it("sends names-only changes on a clip with no Correction through the Speaker route", () => {
    expect(saveRoute(doc, setPerson(doc, "speaker_1", 4), false)).toEqual({ via: "speakers", names: { speaker_1: 4 } });
    expect(saveRoute(doc, setPerson(doc, "speaker_0", null), false)).toEqual({ via: "speakers", names: { speaker_0: null } });
    expect(saveRoute(doc, acceptAll(doc, sugg), false)).toEqual({ via: "speakers", names: { speaker_1: 4 } });
  });
  it("sends the undo of a name the same way", () => {
    expect(saveRoute(setPerson(doc, "speaker_1", 4), doc, false)).toEqual({ via: "speakers", names: { speaker_1: null } });
  });
  it("starts a Correction on the first word or Speaker-label edit", () => {
    const [a, b] = buildTurns(doc.words);
    const edits = [
      editWord(doc, "w1", "world"),
      moveWords(doc, ["w1"], "speaker_1"),
      splitWords(doc, ["w1"]),
      moveBoundary(doc, a, b, 0.55),
      mergeSpeakers(doc, "speaker_1", "speaker_0", 3),
      addSpeaker(doc),
    ];
    for (const next of edits) expect(saveRoute(doc, next, false)).toEqual({ via: "correction" });
  });
  it("saves names into the Correction once the clip has one", () => {
    expect(saveRoute(doc, setPerson(doc, "speaker_1", 4), true)).toEqual({ via: "correction" });
  });
});

describe("isAddedInEditor", () => {
  const sp = (label: string, hasVoice: boolean) => ({ label, hasVoice });
  it("is true for a label with no voice on a clip whose other Speakers have one", () => {
    const speakers = [sp("speaker_0", true), sp("speaker_1", true), sp("speaker_2", false)];
    expect(isAddedInEditor(speakers, "speaker_2")).toBe(true); // listed (the Correction has it) but never embedded
    expect(isAddedInEditor(speakers, "speaker_3")).toBe(true); // not listed at all
    expect(isAddedInEditor(speakers, "speaker_0")).toBe(false);
  });
  it("stays true after a reload: it follows the voice, not the list", () => {
    expect(isAddedInEditor([sp("speaker_0", true), sp("speaker_2", false)], "speaker_2")).toBe(true);
  });
  it("is false everywhere when the clip has no voices (embedding not done)", () => {
    expect(isAddedInEditor([sp("speaker_0", false)], "speaker_0")).toBe(false);
    expect(isAddedInEditor([], "speaker_0")).toBe(false);
  });
});

describe("textOnBlur", () => {
  it("commits text that was changed, so typing is not dropped", () => {
    expect(textOnBlur("gaem", "game")).toBe("game");
    expect(textOnBlur("gaem", "")).toBe("");
  });

  it("does nothing for an unchanged field, which must not confirm an unsure word", () => {
    expect(textOnBlur("gaem", "gaem")).toBeNull();
  });
});

// Crosstalk: different Speakers may overlap, one Speaker's own words never do.
const cw = (id: string, speaker: string, start: number, end: number): Word => ({ id, text: id, start, end, speaker, logprob: null, unsure: false });
const cdoc = (...words: Word[]): Doc => ({ words, persons: {}, known: [...new Set(words.map((x) => x.speaker))], seq: 100 });
const talkingOver = () => cdoc(cw("a1", "speaker_0", 0, 1), cw("a2", "speaker_0", 1, 2), cw("b1", "speaker_1", 0.5, 1.5), cw("a3", "speaker_0", 3, 4));

describe("buildTurns with Crosstalk", () => {
  const line = (t: Turn) => [t.speaker, t.words.map((x) => x.text).join(" ")];
  it("keeps a sentence whole when another Speaker talks over one of its words", () => {
    expect(buildTurns(talkingOver().words).map(line)).toEqual([
      ["speaker_0", "a1 a2 a3"],
      ["speaker_1", "b1"],
    ]);
  });
  it("splits a turn when another Speaker speaks wholly in one of its pauses", () => {
    const words = [cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 1.2, 1.6), cw("a2", "speaker_0", 2, 3)];
    expect(buildTurns(words).map(line)).toEqual([
      ["speaker_0", "a1"],
      ["speaker_1", "b1"],
      ["speaker_0", "a2"],
    ]);
  });
});

describe("overlapIndexes", () => {
  const t = (speaker: string, start: number, end: number): Turn => ({ speaker, start, end, words: [] });
  it("points each turn at the closest earlier turn it overlaps", () => {
    expect(overlapIndexes([t("A", 0, 3), t("B", 1, 2), t("C", 1.5, 4), t("A", 5, 6)])).toEqual([-1, 0, 1, -1]);
  });
  it("does not count turns that only touch", () => {
    expect(overlapIndexes([t("A", 0, 1), t("B", 1, 2)])).toEqual([-1, -1]);
  });
});

describe("turnBoundaries", () => {
  it("lie between consecutive turns of different Speakers that do not overlap, at the middle of the pause", () => {
    const turns = buildTurns([cw("a", "speaker_0", 0, 1), cw("b", "speaker_1", 1.5, 2), cw("c", "speaker_1", 2.5, 3), cw("d", "speaker_0", 3, 4)]);
    expect(turnBoundaries(turns).map((x) => [x.i, x.at])).toEqual([
      [0, 1.25],
      [1, 3],
    ]);
  });
  it("are absent where a turn is run over by Crosstalk, or between turns of one Speaker", () => {
    const run = buildTurns([cw("a", "speaker_0", 0, 1), cw("a2", "speaker_0", 1, 3), cw("b", "speaker_1", 1.2, 1.5)]);
    expect(turnBoundaries(run)).toEqual([]);
    const same = buildTurns([cw("a", "speaker_0", 0, 1), cw("a2", "speaker_0", 5, 6)]);
    expect(turnBoundaries(same)).toEqual([]);
  });
});

describe("firstClash", () => {
  it("is null when only different Speakers overlap, or words touch", () => {
    expect(firstClash(talkingOver().words)).toBe(null);
  });
  it("names the Speaker and time of the earliest same-Speaker overlap", () => {
    const words = [cw("a", "speaker_1", 5, 7), cw("b", "speaker_1", 6, 8), cw("c", "speaker_0", 1, 3), cw("d", "speaker_0", 2, 3)];
    expect(firstClash(words)).toEqual({ speaker: "speaker_0", at: 2 });
  });
  it("lets zero-length words sit on a neighbour's edge", () => {
    expect(firstClash([cw("a", "speaker_0", 0, 1), cw("z", "speaker_0", 1, 1), cw("b", "speaker_0", 1, 2)])).toBe(null);
  });
  it("words the flash with the Speaker's name and the time", () => {
    expect(clashMessage({ speaker: "speaker_1", at: 12.34 }, () => "Speaker 2")).toBe("Speaker 2 already speaks at 12.3 s");
  });
});

describe("relabels with Crosstalk", () => {
  const base = () => cdoc(cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 0.5, 1.5), cw("b2", "speaker_1", 2, 3), cw("a2", "speaker_0", 2.5, 3.5));
  it("go through when no Speaker ends up overlapping itself", () => {
    const d = moveWords(base(), ["a2"], "speaker_2");
    expect(d.words.find((x) => x.id === "a2")?.speaker).toBe("speaker_2");
  });
  it("moveWords changes nothing on a clash and reports the first one", () => {
    const d = base();
    const seen: Clash[] = [];
    expect(moveWords(d, ["a1"], "speaker_1", (c) => seen.push(c))).toBe(d);
    expect(seen).toEqual([{ speaker: "speaker_1", at: 0.5 }]);
  });
  it("splitWords, mergeSpeakers and moveBoundary refuse a clash too", () => {
    const d = base();
    const seen: Clash[] = [];
    expect(splitWords(d, ["a1", "b1"], (c) => seen.push(c))).toBe(d); // both land on the new Speaker, overlapping
    expect(mergeSpeakers(d, "speaker_0", "speaker_1", null, (c) => seen.push(c))).toBe(d);
    const [before, after] = buildTurns(d.words);
    expect(moveBoundary(d, before, after, 0.2, (c) => seen.push(c))).toBe(d);
    expect(seen.map((c) => c.speaker)).toEqual(["speaker_2", "speaker_1", "speaker_1"]);
  });
  it("a refused split takes no label, so the next Speaker still gets it", () => {
    const d = base();
    expect(splitWords(d, ["a1", "b1"]).known).toBe(d.known);
  });
  it("refuse only a new clash, not one the doc already had", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 2), cw("a2", "speaker_0", 1, 3), cw("b1", "speaker_1", 5, 6));
    expect(moveWords(d, ["b1"], "speaker_2").words[2].speaker).toBe("speaker_2");
  });
});

describe("trimSelfOverlaps (on load: an old Correction whose Speaker overlaps itself)", () => {
  it("ends the earlier word where the later one starts, for the same Speaker only", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 2), cw("b1", "speaker_1", 0.5, 3), cw("a2", "speaker_0", 1.5, 3));
    const t = trimSelfOverlaps(d);
    expect(t.words.find((w) => w.id === "a1")).toMatchObject({ start: 0, end: 1.5 });
    expect(t.words.find((w) => w.id === "b1")).toMatchObject({ start: 0.5, end: 3 });
    expect(firstClash(t.words)).toBe(null);
  });
  it("returns the same doc when nothing overlaps, so loading it is no edit", () => {
    const d = talkingOver();
    expect(trimSelfOverlaps(d)).toBe(d);
  });
  it("is not an undo step: the session starts from the trimmed doc", () => {
    const d = cdoc(cw("a1", "speaker_0", 0, 2), cw("a2", "speaker_0", 1.5, 3));
    expect(canUndo(startSession(trimSelfOverlaps(d)))).toBe(false);
  });
});

describe("deleteWords", () => {
  const d = talkingOver();
  it("removes exactly the given words", () => {
    expect(deleteWords(d, ["a1", "b1"]).words.map((w) => w.id)).toEqual(["a2", "a3"]);
  });
  it("returns the same doc for an empty list or unknown ids", () => {
    expect(deleteWords(d, [])).toBe(d);
    expect(deleteWords(d, ["zz"])).toBe(d);
  });
});

describe("insertLine", () => {
  // speaker_0: 0-1 and 5-6; speaker_1: 2-3
  const base = (): Doc => ({ ...cdoc(cw("a", "speaker_0", 0, 1), cw("b", "speaker_0", 5, 6), cw("c", "speaker_1", 2, 3)), seq: 3 });
  const added = (d: Doc) => d.words.filter((w) => w.added);
  const span = (w: Word) => [w.start, w.end];

  it("starts at the end of the line above with natural lengths, marked added and touched, in start order", () => {
    const d = insertLine(base(), "speaker_2", "ja mein ja", 1, 10);
    expect(added(d).map((w) => w.text)).toEqual(["ja", "mein", "ja"]);
    expect(added(d).map(span)).toEqual([[1, 1.126], [1.126, 1.315], [1.315, 1.441]]);
    expect(added(d).every((w) => w.speaker === "speaker_2" && w.touched && w.logprob === null && !w.unsure)).toBe(true);
    expect(d.words.map((w) => w.start)).toEqual([...d.words.map((w) => w.start)].sort((x, y) => x - y));
    expect(new Set(d.words.map((w) => w.id)).size).toBe(d.words.length);
    expect(d.seq).toBe(6);
  });

  it("runs over other Speakers between two close lines", () => {
    const d = insertLine(base(), "speaker_2", "ja mein", 1.9, 10);
    expect(added(d).map(span)).toEqual([[1.9, 2.026], [2.026, 2.215]]);
    expect(at(d, "c")).toMatchObject({ start: 2, end: 3 });
    expect(firstClash(d.words)).toBe(null);
  });

  it("never overlaps the chosen Speaker's own words: a line that does not fit moves later to a gap that does", () => {
    expect(added(insertLine(base(), "speaker_0", "ja mein", 0.9, 10)).map(span)).toEqual([[1, 1.126], [1.126, 1.315]]);
    expect(added(insertLine(base(), "speaker_0", "ja mein", 4.8, 10)).map(span)).toEqual([[6, 6.126], [6.126, 6.315]]);
  });

  it("goes to the clip's start before the first line, and ends with the clip after the last", () => {
    expect(added(insertLine(base(), "speaker_1", "ja mein", 0, 6)).map(span)).toEqual([[0, 0.126], [0.126, 0.315]]);
    expect(added(insertLine(base(), "speaker_1", "ja mein", 6, 8)).map(span)).toEqual([[6, 6.126], [6.126, 6.315]]);
    // Too late for its whole length: another Speaker can talk over the last line.
    expect(added(insertLine(base(), "speaker_1", "ja mein", 6, 6.1)).map(span)).toEqual([[5.785, 5.911], [5.911, 6.1]]);
  });

  it("takes the longest stretch the Speaker has left if it fits nowhere up to the clip's end", () => {
    expect(added(insertLine(base(), "speaker_0", "ja mein", 6, 6.2)).map(span)).toEqual([[6, 6.08], [6.08, 6.2]]);
    expect(added(insertLine(base(), "speaker_0", "ja mein", 4.8, 6.1)).map(span)).toEqual([[4.685, 4.811], [4.811, 5]]);
  });

  it("shares the Speaker's last word with it if that ends with the clip", () => {
    const d = insertLine(base(), "speaker_0", "ja mein", 6, 6);
    expect(span(at(d, "b"))).toEqual([5, 5.231]); // "b" weighs 1.5, "ja" 2, "mein" 3
    expect(added(d).map(span)).toEqual([[5.231, 5.538], [5.538, 6]]);
  });

  it("remembers a new Speaker's label, so deleting its line never lets the label be used again", () => {
    const d = base();
    const withNew = insertLine(d, nextLabel(d), "hi", 1, 2);
    expect(nextLabel(deleteWords(withNew, added(withNew).map((w) => w.id)))).toBe("speaker_3");
  });

  it("returns the same doc for empty text", () => {
    const d = base();
    expect(insertLine(d, "speaker_1", "   ", 1, 2)).toBe(d);
  });

  it("is one session step", () => {
    const d = base();
    const s = record(startSession(d), insertLine(d, "speaker_1", "a b", 1, 2));
    expect(undo(s).doc).toBe(d);
  });
});

describe("currentWordIds during Crosstalk", () => {
  const d = talkingOver();
  it("lists every word being spoken at the playhead, earliest first", () => {
    expect(currentWordIds(d.words, 0.7)).toEqual(["a1", "b1"]);
    expect(currentWordIds(d.words, 1.2)).toEqual(["b1", "a2"]);
  });
  it("is empty after the grace in silence", () => {
    expect(currentWordIds(d.words, 9)).toEqual([]);
  });
});

describe("freeGap", () => {
  const d = talkingOver();
  it("is the stretch around a time between the Speaker's own words, ignoring other Speakers", () => {
    expect(freeGap(d.words, "speaker_0", 2.5, 10)).toEqual({ lo: 2, hi: 3 });
    expect(freeGap(d.words, "speaker_1", 0.2, 10)).toEqual({ lo: 0, hi: 0.5 });
    expect(freeGap(d.words, "speaker_1", 5, 10)).toEqual({ lo: 1.5, hi: 10 });
  });
  it("is null inside one of the Speaker's words, and skips ignored ids", () => {
    expect(freeGap(d.words, "speaker_0", 3.5, 10)).toBe(null);
    expect(freeGap(d.words, "speaker_0", 3.5, 10, ["a3"])).toEqual({ lo: 2, hi: 10 });
  });
});

describe("session redo", () => {
  it("gives back the doc an undo took away, step by step", () => {
    let s = startSession(doc);
    s = record(s, editWord(s.doc, "w1", "world"));
    s = record(s, editWord(s.doc, "w2", ""));
    const edited = s.doc;
    s = undo(undo(s));
    expect(canRedo(s)).toBe(true);
    s = redo(s);
    expect(texts(s.doc)).toEqual(["hello", "world", "hi"]);
    s = redo(s);
    expect(s.doc).toBe(edited);
    expect(canRedo(s)).toBe(false);
    expect(canUndo(s)).toBe(true);
  });
  it("is cleared by a new edit after an undo", () => {
    let s = record(startSession(doc), editWord(doc, "w1", "world"));
    s = undo(s);
    s = record(s, editWord(s.doc, "w2", "yo"));
    expect(canRedo(s)).toBe(false);
  });
  it("changes nothing with an empty stack", () => {
    const s = record(startSession(doc), editWord(doc, "w1", "world"));
    expect(redo(s)).toBe(s);
  });
});

describe("record with a merge key", () => {
  const edits = (s0: ReturnType<typeof startSession>, steps: [string, number][]) =>
    steps.reduce((s, [key, at], i) => record(s, editWord(s.doc, "w1", `v${i}`), key, at), s0);
  it("makes one undo step of repeats of the same key within a second", () => {
    let s = edits(startSession(doc), [["nudge:w1", 0], ["nudge:w1", 400], ["nudge:w1", 1300]]);
    expect(texts(s.doc)[1]).toBe("v2");
    s = undo(s);
    expect(toSave(s.doc)).toEqual(toSave(doc));
    expect(canUndo(s)).toBe(false);
  });
  it("makes separate steps for another key or after a pause", () => {
    const s = edits(startSession(doc), [["a", 0], ["b", 100], ["b", 2000]]);
    expect(s.history).toHaveLength(3);
  });
  it("starts a new step with a plain record after a merged one, and a merge clears redo", () => {
    let s = edits(startSession(doc), [["a", 0], ["a", 10]]);
    s = record(s, editWord(s.doc, "w2", "x"));
    s = record(s, editWord(s.doc, "w2", "y"), "a", 20);
    expect(s.history).toHaveLength(3);
    s = undo(s);
    s = record(s, editWord(s.doc, "w2", "z"), "a", 30);
    expect(canRedo(s)).toBe(false);
  });
});

// Retiming (Fireshare e0b3d6d9 correctionModel.test.js "moveWord" / "setEdge" / "planRetime"): a
// and b share an edge (5 ms apart, under 10 ms), c stands alone.
const retimeDoc = (): Doc => ({
  words: [
    { id: "a", text: "a", start: 0, end: 1, speaker: "s", unsure: true, logprob: -2, added: true },
    { id: "b", text: "b", start: 1.005, end: 2, speaker: "s", unsure: false, logprob: -1 },
    { id: "c", text: "c", start: 3, end: 4, speaker: "s", unsure: false, logprob: null },
  ],
  persons: {},
  known: ["s"],
  seq: 3,
});
const at = (d: Doc, id: string) => d.words.find((w) => w.id === id) as Word;

describe("moveWord", () => {
  it("moves a word keeping its length, touched, without logprob, unsure or added", () => {
    const d = moveWord(retimeDoc(), "c", 3.3, 10);
    expect(at(d, "c")).toMatchObject({ start: 3.3, end: 4.3, touched: true, unsure: false, logprob: null });
    expect(moveWord(retimeDoc(), "a", 0, 10)).toEqual(retimeDoc()); // a no-op does not touch
    expect(at(moveWord(retimeDoc(), "a", 0.001, 10), "a")).not.toHaveProperty("added");
  });
  it("clamps at both neighbours, at 0 and at the Clip's end, and never pushes", () => {
    expect(at(moveWord(retimeDoc(), "c", 0, 10), "c")).toMatchObject({ start: 2, end: 3 });
    expect(at(moveWord(retimeDoc(), "c", 9, 10), "c")).toMatchObject({ start: 9, end: 10 });
    expect(at(moveWord(retimeDoc(), "a", -5, 10), "a")).toMatchObject({ start: 0, end: 1 });
    const d = moveWord(retimeDoc(), "b", 0, 10);
    expect(at(d, "b")).toMatchObject({ start: 1, end: 1.995 });
    expect(at(d, "a")).toMatchObject({ start: 0, end: 1 });
    expect(at(moveWord(retimeDoc(), "b", 2.5, 10), "b")).toMatchObject({ start: 2.005, end: 3 });
  });
  it("rounds to the ms and returns the same doc for no change", () => {
    expect(at(moveWord(retimeDoc(), "c", 3.12349, 10), "c").start).toBe(3.123);
    const d = retimeDoc();
    expect(moveWord(d, "c", 3, 10)).toBe(d);
    expect(moveWord(d, "zzz", 3, 10)).toBe(d);
  });
});

describe("setEdge", () => {
  it("holds the 20 ms minimum length", () => {
    expect(at(setEdge(retimeDoc(), "c", "end", 3, 10), "c")).toMatchObject({ start: 3, end: 3.02 });
    expect(at(setEdge(retimeDoc(), "c", "start", 9, 10), "c")).toMatchObject({ start: 3.98, end: 4 });
  });
  it("moves the edge a neighbour within 10 ms shares along, never below its minimum", () => {
    const d = setEdge(retimeDoc(), "b", "start", 0.5, 10);
    expect(at(d, "b").start).toBe(0.5);
    expect(at(d, "a")).toMatchObject({ start: 0, end: 0.5 });
    const e = setEdge(retimeDoc(), "b", "start", -3, 10);
    expect(at(e, "b").start).toBe(0.02);
    expect(at(e, "a")).toMatchObject({ start: 0, end: 0.02 });
    const g = setEdge(retimeDoc(), "a", "end", 1.5, 10);
    expect(at(g, "a").end).toBe(1.5);
    expect(at(g, "b").start).toBe(1.5);
  });
  it("opens a pause when a word shrinks away from a touching neighbour, which stays put", () => {
    const d = setEdge(retimeDoc(), "b", "start", 1.3, 10);
    expect(at(d, "b")).toMatchObject({ start: 1.3, end: 2 });
    expect(at(d, "a")).toEqual(at(retimeDoc(), "a"));
    const e = setEdge(retimeDoc(), "a", "end", 0.7, 10);
    expect(at(e, "a")).toMatchObject({ start: 0, end: 0.7 });
    expect(at(e, "b")).toEqual(at(retimeDoc(), "b"));
    // inside the 10 ms, growing only closes the pause: the neighbour does not move
    expect(at(setEdge(retimeDoc(), "b", "start", 1.002, 10), "a")).toEqual(at(retimeDoc(), "a"));
  });
  it("moves only the neighbour's edge: it keeps its unsure, logprob and added", () => {
    expect(at(setEdge(retimeDoc(), "b", "start", 0.5, 10), "a")).toEqual({ ...at(retimeDoc(), "a"), end: 0.5 });
    expect(at(setEdge(retimeDoc(), "a", "end", 1.5, 10), "b")).toEqual({ ...at(retimeDoc(), "b"), start: 1.5 });
  });
  it("only clamps at a neighbour that does not touch, at 0 and at the Clip's end", () => {
    const d = setEdge(retimeDoc(), "b", "end", 9, 10);
    expect(at(d, "b").end).toBe(3);
    expect(at(d, "c")).toEqual(at(retimeDoc(), "c"));
    expect(at(setEdge(retimeDoc(), "c", "end", 99, 10), "c").end).toBe(10);
    expect(at(setEdge(retimeDoc(), "a", "start", -1, 10), "a").start).toBe(0);
  });
  it("touches the word and clears added; no change returns the same doc", () => {
    const d = setEdge(retimeDoc(), "a", "end", 0.9, 10);
    expect(at(d, "a")).toMatchObject({ unsure: false, touched: true, logprob: null });
    expect(at(d, "a")).not.toHaveProperty("added");
    const s = retimeDoc();
    expect(setEdge(s, "c", "end", 4, 10)).toBe(s);
  });
});

describe("planRetime", () => {
  it("lists the changed words only", () => {
    expect(planRetime(retimeDoc().words, "b", RETIME.START, 0.5, 10)).toEqual([
      { id: "b", start: 0.5, end: 2 },
      { id: "a", start: 0, end: 0.5 },
    ]);
    expect(planRetime(retimeDoc().words, "c", RETIME.MOVE, 3, 10)).toEqual([]);
  });
});

describe("planRetime with Crosstalk", () => {
  it("clamps a move at the same Speaker's neighbours only, running over other Speakers", () => {
    const d = talkingOver();
    expect(planRetime(d.words, "a2", RETIME.MOVE, 0.2, 10)).toEqual([]);
    expect(planRetime(d.words, "b1", RETIME.MOVE, 0.9, 10)).toEqual([{ id: "b1", start: 0.9, end: 1.9 }]);
    expect(planRetime(d.words, "a2", RETIME.MOVE, 2.5, 10)).toEqual([{ id: "a2", start: 2, end: 3 }]);
  });
  it("lets an edge run into another Speaker's word", () => {
    expect(planRetime(talkingOver().words, "b1", RETIME.END, 2.5, 10)).toEqual([{ id: "b1", start: 0.5, end: 2.5 }]);
  });
  it("moves a shared edge only with a touching word of the same Speaker", () => {
    // a1 and a2 touch at 1: dragging a2's start left pushes a1's end along
    expect(planRetime(talkingOver().words, "a2", RETIME.START, 0.8, 10)).toEqual([
      { id: "a2", start: 0.8, end: 2 },
      { id: "a1", start: 0, end: 0.8 },
    ]);
    // a word of another Speaker starting where b1 ends is no neighbour
    const e = cdoc(cw("b1", "speaker_1", 0, 1), cw("a1", "speaker_0", 1, 2));
    expect(planRetime(e.words, "b1", RETIME.END, 1.5, 10)).toEqual([{ id: "b1", start: 0, end: 1.5 }]);
  });
  it("keeps words sorted by start after a move over another Speaker", () => {
    expect(moveWord(talkingOver(), "b1", 2.2, 10).words.map((x) => x.id)).toEqual(["a1", "a2", "b1", "a3"]);
  });
});

// Stretching a selection: a (1-1.4), a pause, b (1.5-2) and c (2-2.2) of s0, with x (0-0.5) well before
// them and y (3-4) after; s1's t talks over them.
const sentence = (...more: Word[]): Doc =>
  cdoc(cw("x", "s0", 0, 0.5), cw("a", "s0", 1, 1.4), cw("b", "s0", 1.5, 2), cw("t", "s1", 1.8, 2.6), cw("c", "s0", 2, 2.2), ...(more.length ? more : [cw("y", "s0", 3, 4)]));
const ABC = ["a", "b", "c"];
const spans = (d: Doc, ...ids: string[]) => ids.map((id) => [at(d, id).start, at(d, id).end]);

describe("stretchWords (the outer edge of several selected words)", () => {
  it("stretches and shrinks by the end, pauses too, and leaves the start and everyone else alone", () => {
    const longer = stretchWords(sentence(), ABC, "end", 2.8, 10); // 1.2 s become 1.8 s
    expect(spans(longer, ...ABC)).toEqual([[1, 1.6], [1.75, 2.5], [2.5, 2.8]]);
    expect(spans(longer, "x", "t", "y")).toEqual([[0, 0.5], [1.8, 2.6], [3, 4]]);
    expect(spans(stretchWords(sentence(), ABC, "end", 1.6, 10), ...ABC)).toEqual([[1, 1.2], [1.25, 1.5], [1.5, 1.6]]);
  });
  it("stretches and shrinks by the start, and leaves the end alone", () => {
    expect(spans(stretchWords(sentence(), ABC, "start", 0.7, 10), ...ABC)).toEqual([[0.7, 1.2], [1.325, 1.95], [1.95, 2.2]]);
    expect(spans(stretchWords(sentence(), ABC, "start", 1.6, 10), ...ABC)).toEqual([[1.6, 1.8], [1.85, 2.1], [2.1, 2.2]]);
  });
  it("takes the words in any order", () => {
    expect(stretchWords(sentence(), ["c", "a", "b"], "end", 2.8, 10)).toEqual(stretchWords(sentence(), ABC, "end", 2.8, 10));
  });
  it("stops at a neighbour with a gap, over other Speakers' words", () => {
    expect(spans(stretchWords(sentence(), ABC, "end", 9, 10), "c", "y")).toEqual([[2.667, 3], [3, 4]]);
    expect(spans(stretchWords(sentence(), ABC, "start", 0, 10), "x", "a")[0]).toEqual([0, 0.5]);
    expect(at(stretchWords(sentence(), ABC, "start", 0, 10), "a").start).toBe(0.5);
  });
  it("pushes the edge of a touching neighbour along, to its minimum length", () => {
    const d = sentence(cw("y", "s0", 2.205, 3));
    expect(spans(stretchWords(d, ABC, "end", 2.5, 10), "c", "y")).toEqual([[2.25, 2.5], [2.5, 3]]);
    expect(at(stretchWords(d, ABC, "end", 9, 10), "y")).toMatchObject({ start: 2.98, end: 3 });
    expect(spans(stretchWords(sentence(), ["b", "c"], "start", 1.3, 10), "a", "b")).toEqual([[1, 1.4], [1.4, 1.971]]);
    expect(spans(stretchWords(d, ["c", "y"], "start", 1.8, 10), "b", "c")).toEqual([[1.5, 1.8], [1.8, 2.04]]);
    expect(at(stretchWords(d, ["c", "y"], "start", 0, 10), "b")).toMatchObject({ start: 1.5, end: 1.52 });
  });
  it("leaves a touching neighbour alone when it shrinks away from it", () => {
    const d = sentence(cw("y", "s0", 2.205, 3));
    expect(at(stretchWords(d, ABC, "end", 2, 10), "y")).toEqual(at(d, "y"));
  });
  it("stops at the clip's start and end", () => {
    const d = cdoc(cw("a", "s0", 1, 2), cw("b", "s0", 2, 3));
    expect(spans(stretchWords(d, ["a", "b"], "start", -5, 4), "a", "b")).toEqual([[0, 1.5], [1.5, 3]]);
    expect(spans(stretchWords(d, ["a", "b"], "end", 50, 4), "a", "b")).toEqual([[1, 2.5], [2.5, 4]]);
  });
  it("shrinks until the shortest word has 20 ms", () => {
    // c has 0.2 s, so a tenth of the length is the least
    expect(spans(stretchWords(sentence(), ABC, "end", 0, 10), ...ABC)).toEqual([[1, 1.04], [1.05, 1.1], [1.1, 1.12]]);
    expect(spans(stretchWords(sentence(), ABC, "start", 9, 10), ...ABC)).toEqual([[2.08, 2.12], [2.13, 2.18], [2.18, 2.2]]);
  });
  it("lets a word that is shorter already grow only, and one without a length stay so", () => {
    const d = cdoc(cw("a", "s0", 1, 1.01), cw("b", "s0", 1.01, 2));
    expect(stretchWords(d, ["a", "b"], "end", 1.5, 10)).toBe(d);
    expect(spans(stretchWords(d, ["a", "b"], "end", 3, 10), "a", "b")).toEqual([[1, 1.02], [1.02, 3]]);
    const none = cdoc(cw("a", "s0", 1, 1), cw("b", "s0", 1, 2));
    expect(spans(stretchWords(none, ["a", "b"], "end", 1.5, 10), "a", "b")).toEqual([[1, 1], [1, 1.5]]);
  });
  it("never makes the Speaker overlap itself, whatever is rounded", () => {
    const words = [31, 47, 20, 113, 29, 71, 20, 53].reduce<Word[]>((ws, ms, i) => {
      const start = (ws.length ? Math.round(ws[ws.length - 1].end * 1000) : 1000) + (i % 3);
      return [...ws, cw(`w${i}`, "s0", start / 1000, (start + ms) / 1000)];
    }, []);
    const ids = words.map((w) => w.id);
    const d = cdoc(cw("p", "s0", 0.5, words[0].start), ...words, cw("q", "s0", words[7].end, 3));
    for (let ms = 400; ms < 3100; ms += 1) {
      for (const edge of ["start", "end"] as const) {
        const next = stretchWords(d, ids, edge, ms / 1000, 10);
        expect(firstClash(next.words)).toBeNull();
        expect(next.words.map((w) => w.id)).toEqual(d.words.map((w) => w.id));
        expect(Math.min(...next.words.map((w) => Math.round((w.end - w.start) * 1000)))).toBeGreaterThanOrEqual(20);
        if (edge === "end") expect(at(next, "w0").start).toBe(words[0].start);
        else expect(at(next, "w7").end).toBe(words[7].end);
      }
    }
  });
  it("counts the words as placed by a person, but not the neighbour that gave way", () => {
    const raw = { unsure: true, logprob: -2, added: true };
    const d = cdoc({ ...cw("a", "s0", 1, 2), ...raw }, { ...cw("b", "s0", 2, 3), ...raw }, { ...cw("y", "s0", 3, 4), ...raw });
    const next = stretchWords(d, ["a", "b"], "end", 3.5, 10);
    for (const id of ["a", "b"]) {
      expect(at(next, id)).toMatchObject({ touched: true, unsure: false, logprob: null });
      expect(at(next, id)).not.toHaveProperty("added");
    }
    expect(at(next, "y")).toEqual({ ...at(d, "y"), start: 3.5 });
  });
  it("is the retiming of one word for one word, and nothing where words can't be stretched", () => {
    expect(planStretch(sentence().words, ["a"], "end", 1.45, 10)).toEqual(planRetime(sentence().words, "a", "end", 1.45, 10));
    const d = sentence();
    for (const ids of [[], ["a", "t"], ["a", "c"]]) expect(stretchWords(d, ids, "end", 2.8, 10)).toBe(d);
    expect(stretchWords(d, ABC, "end", 2.2, 10)).toBe(d);
  });
});

describe("which words an edge stretches", () => {
  it("is all selected ones at their outer edges, one word at an edge between them or outside", () => {
    const { words } = sentence();
    expect(wordsOnEdge(words, ["c", "a", "b"], "a", "start")).toEqual(ABC);
    expect(wordsOnEdge(words, ABC, "c", "end")).toEqual(ABC);
    expect(wordsOnEdge(words, ABC, "a", "end")).toEqual(["a"]);
    expect(wordsOnEdge(words, ABC, "b", "start")).toEqual(["b"]);
    expect(wordsOnEdge(words, ABC, "c", "start")).toEqual(["c"]);
    expect(wordsOnEdge(words, ABC, "y", "end")).toEqual(["y"]);
  });
  it("is one word when one is selected, two Speakers are, or a word between them isn't", () => {
    const { words } = sentence();
    expect(wordsOnEdge(words, ["c"], "c", "end")).toEqual(["c"]);
    expect(wordsOnEdge(words, ["b", "c", "t"], "c", "end")).toEqual(["c"]);
    expect(wordsOnEdge(words, ["a", "c"], "c", "end")).toEqual(["c"]);
    expect([["c"], ["b", "t"], ["a", "c"]].map((ids) => stretchGroup(words, ids))).toEqual(["too few", "several Speakers", "word between"]);
  });
});

// Group moves (Fireshare e0b3d6d9 "moveGroup" / "planGroupMove"): Alt+arrow on several selected
// words, and #118's drag. s0 has a (1-2) and b (3-4); s1 has c (2-3) and d (6-7).
const gw = (id: string, speaker: string, start: number, end: number) => cw(id, speaker, start, end);
const groupDoc = () => cdoc(gw("a", "s0", 1, 2), gw("b", "s0", 3, 4), gw("c", "s1", 2, 3), gw("d", "s1", 6, 7));
const pos = (d: Doc, id: string) => {
  const w = at(d, id);
  return [w.start, w.end, w.speaker];
};

describe("moveGroup", () => {
  it("shifts the words together, keeping their relative timing, as one doc change", () => {
    const d = moveGroup(groupDoc(), ["a", "b"], 1.5, null, 20);
    expect(pos(d, "a")).toEqual([2.5, 3.5, "s0"]);
    expect(pos(d, "b")).toEqual([4.5, 5.5, "s0"]);
    expect(at(d, "a").touched).toBe(true);
  });
  it("clamps at the Speaker's own neighbour and does not jump over it", () => {
    expect(pos(moveGroup(groupDoc(), ["a"], 10, null, 20), "a")).toEqual([2, 3, "s0"]);
    expect(pos(moveGroup(groupDoc(), ["a"], 1.5, null, 20), "a")).toEqual([2, 3, "s0"]);
  });
  it("clamps per target Speaker: moved words stay clear of that Speaker's own words", () => {
    expect(pos(moveGroup(groupDoc(), ["a"], 0, "s1", 20), "a")).toEqual([1, 2, "s1"]);
    expect(pos(moveGroup(groupDoc(), ["a"], 2.5, "s1", 20), "a")).toEqual([3.5, 4.5, "s1"]);
    expect(pos(moveGroup(groupDoc(), ["a"], 1.5, "s1", 20), "a")).toEqual([3, 4, "s1"]);
  });
  it("lets other Speakers be run over (Crosstalk)", () => {
    expect(pos(moveGroup(groupDoc(), ["b"], -1, "s0", 20), "b")).toEqual([2, 3, "s0"]);
  });
  it("refuses when the group fits nowhere and says so", () => {
    const d = cdoc(gw("a", "s0", 0, 4), gw("x", "s1", 0, 1), gw("y", "s1", 1.5, 2.5));
    let seen = "";
    expect(moveGroup(d, ["a"], 0, "s1", 6, { onNoRoom: () => (seen = "room") })).toBe(d);
    expect(seen).toBe("room");
  });
  it("moves to a new Speaker label with no neighbours", () => {
    const d = moveGroup(groupDoc(), ["a", "c"], 0.5, "speaker_9", 20);
    expect(pos(d, "a")).toEqual([1.5, 2.5, "speaker_9"]);
    expect(pos(d, "c")).toEqual([2.5, 3.5, "speaker_9"]);
  });
  it("refuses a move that would overlap the group itself on the target Speaker", () => {
    const d = cdoc(gw("a", "s0", 1, 2), gw("c", "s1", 1.5, 2.5));
    let clash: Clash | null = null;
    expect(moveGroup(d, ["a", "c"], 0, "s2", 20, { onClash: (c) => (clash = c) })).toBe(d);
    expect(clash).toMatchObject({ speaker: "s2" });
  });
  it("never leaves 0..the Clip's end", () => {
    expect(pos(moveGroup(groupDoc(), ["a", "b"], -5, null, 20), "a")).toEqual([0, 1, "s0"]);
    expect(pos(moveGroup(groupDoc(), ["c", "d"], 50, null, 20), "d")).toEqual([19, 20, "s1"]);
  });
  it("returns the same doc when nothing moves", () => {
    const d = groupDoc();
    expect(moveGroup(d, ["a"], 0, null, 20)).toBe(d);
    expect(moveGroup(d, [], 1, null, 20)).toBe(d);
  });
});

describe("a drag dropped below the last Speaker row", () => {
  it("gives the words a new Speaker (nextLabel), kept in time, whose label is never used again", () => {
    const d = groupDoc();
    const label = nextLabel(d);
    const next = moveGroup(d, ["a", "b"], 0, label, 20);
    expect(pos(next, "a")).toEqual([1, 2, label]);
    expect(speakerLabels(next)).toContain(label);
    expect(nextLabel(moveGroup(next, ["a", "b"], 0, "s0", 20))).not.toBe(label);
  });
});

describe("planGroupMove", () => {
  it("gives the clamped shift, or null when there is no room", () => {
    const d = groupDoc();
    expect(planGroupMove(d.words, ["a"], 1.5, null, 20)).toBeCloseTo(1, 5);
    expect(planGroupMove(d.words, ["a", "b"], 100, null, 20)).toBeCloseTo(16, 5);
    expect(planGroupMove([gw("a", "s0", 0, 5), gw("x", "s1", 1, 2)], ["a"], 0, "s1", 6)).toBe(null);
  });
});

describe("a run of nudges", () => {
  // What Alt+→ does to one selected word: a move 10 ms later, keyed so a run merges.
  const nudge = (d: Doc, id: string, dt: number) => moveWord(d, id, at(d, id).start + dt, 10);
  it("is one undo step while the presses come within a second of each other", () => {
    let s = startSession(retimeDoc());
    s = record(s, nudge(s.doc, "c", 0.01), "nudge:c:move", 1000);
    s = record(s, nudge(s.doc, "c", 0.01), "nudge:c:move", 1800);
    s = record(s, nudge(s.doc, "c", 0.01), "nudge:c:move", 2700);
    expect(at(s.doc, "c").start).toBe(3.03);
    expect(s.history).toHaveLength(1);
    expect(at(undo(s).doc, "c").start).toBe(3);
  });
  it("starts a new step after a pause, for another key, or after a plain edit", () => {
    const s = record(startSession(retimeDoc()), nudge(retimeDoc(), "c", 0.01), "k", 1000);
    expect(record(s, nudge(s.doc, "c", 0.01), "k", 2500).history).toHaveLength(2);
    expect(record(s, nudge(s.doc, "c", 0.01), "j", 1100).history).toHaveLength(2);
    const plain = record(s, nudge(s.doc, "c", 0.01));
    expect(record(plain, nudge(plain.doc, "c", 0.01), "k", 1200).history).toHaveLength(3);
  });
  it("keeps no step for a nudge that changes nothing (clamped)", () => {
    const s = startSession(retimeDoc());
    expect(record(s, nudge(s.doc, "a", -0.01), "nudge:a:move", 1)).toBe(s);
  });
  it("redoes as one step", () => {
    let s = startSession(retimeDoc());
    for (const t of [1000, 1500, 2000]) s = record(s, nudge(s.doc, "c", 0.01), "k", t);
    s = undo(s);
    expect(at(s.doc, "c").start).toBe(3);
    s = redo(s);
    expect(at(s.doc, "c").start).toBe(3.03);
    expect(canRedo(s)).toBe(false);
  });
  it("of a group moves every selected word, clamped together", () => {
    let s = startSession(groupDoc());
    for (const t of [0, 300]) s = record(s, moveGroup(s.doc, ["a", "b"], 0.05, null, 20), "nudge:a,b", t);
    expect(pos(s.doc, "a")).toEqual([1.1, 2.1, "s0"]);
    expect(pos(s.doc, "b")).toEqual([3.1, 4.1, "s0"]);
    expect(s.history).toHaveLength(1);
  });
});

// Drawing words (Fireshare e0b3d6d9 "drawing words" / "defaultSpan"): a drag on empty space in a
// Speaker row. speaker_0: 0-1, 1-2 and 3-4; speaker_1: 0.5-1.5.
describe("drawing words", () => {
  const d = talkingOver();
  it("clamps the drawn span to the Speaker's own free gap, in either drag direction", () => {
    expect(drawSpan(d.words, "speaker_0", 2.2, 5, 10)).toEqual({ start: 2.2, end: 3 });
    expect(drawSpan(d.words, "speaker_0", 2.8, 2.1, 10)).toEqual({ start: 2.1, end: 2.8 });
    expect(drawSpan(d.words, "speaker_0", 4.5, 99, 10)).toEqual({ start: 4.5, end: 10 });
  });
  it("allows Crosstalk: other Speakers' words do not limit the span", () => {
    expect(drawSpan(d.words, "speaker_1", 1.6, 3.5, 10)).toEqual({ start: 1.6, end: 3.5 });
    const next = drawWord(d, "speaker_1", 1.6, 2.5, 10, "yeah");
    expect(firstClash(next.words)).toBe(null);
    expect(next.words.find((w) => w.text === "yeah")).toMatchObject({ start: 1.6, end: 2.5, speaker: "speaker_1", added: true, touched: true, unsure: false });
  });
  it("refuses a span that starts inside one of the Speaker's words", () => {
    expect(drawSpan(d.words, "speaker_0", 3.5, 5, 10)).toBe(null);
  });
  it("takes a drag under 20 ms for a click: no span", () => {
    expect(drawSpan(d.words, "speaker_0", 2.2, 2.215, 10)).toBe(null);
    expect(drawSpan(d.words, "speaker_0", 2.2, 2.22, 10)).toEqual({ start: 2.2, end: 2.22 });
  });
  it("gives the new word the next id and keeps the words sorted", () => {
    const id = nextWordId(d);
    const next = drawWord(d, "speaker_0", 2.2, 2.6, 10, "um");
    expect(next.words.map((w) => w.id)).toContain(id);
    expect(next.words.map((w) => w.start)).toEqual([...next.words.map((w) => w.start)].sort((a, b) => a - b));
    expect(next.seq).toBe(d.seq + 1);
  });
  it("leaves the doc unchanged when the text is empty, so a draw left empty is no edit", () => {
    expect(drawWord(d, "speaker_0", 2.2, 2.6, 10, "")).toBe(d);
    expect(drawWord(d, "speaker_0", 2.2, 2.6, 10, "   ")).toBe(d);
    expect(record(startSession(d), drawWord(d, "speaker_0", 2.2, 2.6, 10, "")).history).toHaveLength(0);
  });
  it("shares exactly the block between several words, however long or short it is", () => {
    const drawn = (end: number, text: string) => drawWord(d, "speaker_0", 2.2, end, 10, text).words.filter((w) => w.added).map((w) => [w.start, w.end]);
    expect(drawn(2.95, "ja mein")).toEqual([[2.2, 2.5], [2.5, 2.95]]);
    expect(drawn(2.3, "ja mein")).toEqual([[2.2, 2.24], [2.24, 2.3]]);
    expect(drawn(2.26, "ja Donaudampfschifffahrt ja")).toEqual([[2.2, 2.22], [2.22, 2.24], [2.24, 2.26]]);
    expect(drawn(2.3, "ja Donaudampfschifffahrt ja")).toEqual([[2.2, 2.22], [2.22, 2.28], [2.28, 2.3]]);
  });
  it("runs past a block without 20 ms for each word, shifting the Speaker's next word if it must", () => {
    const next = drawWord(d, "speaker_0", 2.98, 3, 10, "um yes");
    expect(next.words.filter((w) => w.added).map((w) => [w.start, w.end])).toEqual([[2.98, 3], [3, 3.02]]);
    expect(at(next, "a3")).toMatchObject({ start: 3.02, end: 4.02 });
    expect(at(next, "b1")).toBe(at(d, "b1"));
    expect(firstClash(next.words)).toBe(null);
  });
  it("draw plus typing is one undo step", () => {
    const s = record(startSession(d), drawWord(d, "speaker_0", 2.2, 2.6, 10, "um"));
    expect(undo(s).doc).toBe(d);
  });
});

describe("defaultSpan", () => {
  const d = talkingOver();
  it("is 0.3 s from the point, inside the Speaker's free gap", () => {
    expect(defaultSpan(d.words, "speaker_0", 2.2, 10)).toEqual({ start: 2.2, end: 2.5 });
    expect(defaultSpan(d.words, "speaker_0", 2.9, 10)).toEqual({ start: 2.7, end: 3 });
    expect(defaultSpan(d.words, "speaker_1", 0.7, 10)).toBe(null); // inside speaker_1's own word
  });
});

describe('insertAfter ("Insert word after", the right-click menu)', () => {
  const d = cdoc(cw("a1", "speaker_0", 0, 1), cw("a2", "speaker_0", 3, 4));
  it("adds the typed word after it with its natural length, marked added, in one step", () => {
    const e = insertAfter(d, "a1", "neu", 10);
    expect(e.words.find((x) => x.text === "neu")).toMatchObject({ speaker: "speaker_0", start: 1, end: 1.158, added: true });
    expect(e.words.map((x) => x.text)).toEqual(["a1", "neu", "a2"]);
    expect(at(e, "a1")).toBe(at(d, "a1"));
    expect(undo(record(startSession(d), e)).doc).toBe(d);
  });
  const gapOf = (gap: number) => cdoc(cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 1, 1.05), cw("a2", "speaker_0", 1 + gap, 4));
  const typed = (d: Doc) => d.words.filter((w) => w.added).map((w) => [w.start, w.end]);
  it("fills a gap shorter than that, over another Speaker's words", () => {
    expect(typed(insertAfter(gapOf(2), "a1", "ja mein", 10))).toEqual([[1, 1.126], [1.126, 1.315]]);
    expect(typed(insertAfter(gapOf(0.2), "a1", "ja mein", 10))).toEqual([[1, 1.08], [1.08, 1.2]]);
  });
  it("shares the word's own span, by weight, where there is no real gap", () => {
    for (const gap of [0, 0.05]) {
      const e = insertAfter(gapOf(gap), "a1", "ja mein", 10); // "a1" weighs 2, "ja" 2, "mein" 3
      expect(at(e, "a1")).toMatchObject({ text: "a1", start: 0, end: 0.286 });
      expect(typed(e)).toEqual([[0.286, 0.571], [0.571, 1]]);
    }
  });
  it("stays inside the clip after the last word", () => {
    const last = cdoc(cw("a1", "speaker_0", 0, 1));
    expect(typed(insertAfter(last, "a1", "ja mein", 1.2))).toEqual([[1, 1.08], [1.08, 1.2]]);
    expect(lastOf(typed(insertAfter(last, "a1", "ja mein", 1)))).toEqual([0.571, 1]);
  });
  it("leaves the doc as it was for an empty text or an unknown word", () => {
    expect(insertAfter(d, "a1", "  ", 10)).toBe(d);
    expect(insertAfter(d, "nope", "x", 10)).toBe(d);
  });
  it("shows about where the word will land before anything is typed", () => {
    const sp = insertAfterSpan(d, "a1", 10)!;
    expect(sp.start).toBe(1);
    expect(sp.end).toBeCloseTo(1.3, 1);
    expect(insertAfterSpan(gapOf(0.15), "a1", 10)).toEqual({ start: 1, end: 1.15 });
    expect(insertAfterSpan(d, "nope", 10)).toBe(null);
  });
});

// Selection by word ids (Fireshare e0b3d6d9 "selectedIds" / "selection by ids" / "speakerSpan").
describe("selectedIds", () => {
  // z is zero-length, on the edge between a and b
  const words = [cw("a", "s0", 0, 1), cw("z", "s0", 1, 1), cw("b", "s0", 1, 2)];
  it("takes the words whose middle lies in a dragged time range", () => {
    expect([...selectedIds(words, { a: 0, b: 1.2 })]).toEqual(["a", "z"]);
    expect([...selectedIds(words, null)]).toEqual([]);
  });
  it("selects exactly the clicked word, even next to a zero-length one", () => {
    for (const w of words) expect([...selectedIds(words, wordRange(w))]).toEqual([w.id]);
  });
  it("selects nothing for a word that is gone", () => {
    expect([...selectedIds(words.slice(0, 1), wordRange(words[2]))]).toEqual([]);
  });
});

describe("selection by ids", () => {
  const words = [cw("a", "s0", 0, 1), cw("b", "s1", 1, 2), cw("c", "s0", 2, 3)];
  it("idsRange selects exactly those words, whatever lies in between, spanning their times", () => {
    const r = idsRange(words, ["a", "c"]);
    expect([...selectedIds(words, r)]).toEqual(["a", "c"]);
    expect(r).toMatchObject({ a: 0, b: 3 });
  });
  it("an empty list is no selection", () => {
    expect(idsRange(words, [])).toBe(null);
  });
  it("toggleWord adds a word to the selection and removes it again", () => {
    const two = toggleWord(words, wordRange(words[0]), words[2]);
    expect([...selectedIds(words, two)]).toEqual(["a", "c"]);
    const back = toggleWord(words, two, words[0]);
    expect([...selectedIds(words, back)]).toEqual(["c"]);
    expect(toggleWord(words, back, words[2])).toBe(null);
  });
  it("toggleWord on a time range starts from the words in it", () => {
    expect([...selectedIds(words, toggleWord(words, { a: 0, b: 2 }, words[1]))]).toEqual(["a"]);
  });
  it("deleting a selection removes exactly its words as one undo step", () => {
    const d = cdoc(...words);
    const ids = [...selectedIds(d.words, idsRange(d.words, ["a", "c"]))];
    const s = record(startSession(d), deleteWords(d, ids));
    expect(s.doc.words.map((w) => w.id)).toEqual(["b"]);
    expect(undo(s).doc).toBe(d);
  });
});

describe("speakerSpan (a drag across words selects one Speaker)", () => {
  const d = cdoc(cw("a1", "speaker_0", 0, 1), cw("b1", "speaker_1", 1.1, 1.4), cw("a2", "speaker_0", 1.5, 2), cw("a3", "speaker_0", 2, 3));
  it("keeps only the words of the Speaker the drag started on, between the two ends", () => {
    expect(speakerSpan(d.words, 0, 2).map((w) => w.id)).toEqual(["a1", "a2"]);
    expect(speakerSpan(d.words, 3, 1).map((w) => w.id)).toEqual(["a2", "a3"]);
    expect(speakerSpan(d.words, 1, 1).map((w) => w.id)).toEqual(["b1"]);
  });
});

// How long typed words take (spec #206). Not in Fireshare's model.
describe("naturalLength", () => {
  const alone = (text: string) => naturalLength([], "s", text);
  it("is 0.063 s for each syllable and each two letters", () => {
    expect(alone("ja")).toBeCloseTo(0.126, 6); // 1 syllable, 2 letters
    expect(alone("Nierenwerte")).toBeCloseTo(9.5 * 0.063, 6); // Nie-ren-wer-te, 11 letters
    expect(alone("ja Nierenwerte")).toBeCloseTo(11.5 * 0.063, 6);
  });
  it("takes a double vowel for one syllable, umlauts and ß for letters", () => {
    expect(alone("Häuser")).toBeCloseTo(5 * 0.063, 6); // Häu-ser
    expect(alone("Größe")).toBeCloseTo(4.5 * 0.063, 6); // Grö-ße
    expect(alone("Größe".normalize("NFD"))).toBeCloseTo(4.5 * 0.063, 6);
    for (const one of ["mein", "Baum", "neun", "viel", "good", "Haar"]) expect(alone(one)).toBeCloseTo(3 * 0.063, 6);
  });
  it("doesn't count punctuation", () => {
    expect(alone("„ja!?“")).toBeCloseTo(alone("ja"), 6);
    expect(alone("geht's")).toBeCloseTo(alone("gehts"), 6);
  });
  it("gives every word at least one syllable and one letter, and counts digits as letters", () => {
    expect(alone("hm")).toBeCloseTo(2 * 0.063, 6);
    expect(alone("2026")).toBeCloseTo(3 * 0.063, 6);
    expect(alone("…")).toBeCloseTo(1.5 * 0.063, 6);
  });

  // "ja" takes 0.126 s at pace 1.
  const said = (lengths: number[], more: Partial<Word> = {}) => lengths.map((s, i): Word => ({ ...cw(`p${i}`, "s", i * 5, i * 5 + s), text: "ja", ...more }));
  const pace = (words: Word[]) => naturalLength(words, "s", "ja") / 0.126;
  it("follows the Speaker's pace, the median of their words", () => {
    expect(pace(said([0.189, 0.189, 0.189, 0.189, 4]))).toBeCloseTo(1.5, 6);
    expect(pace(said([0.063, 0.0882, 0.0882, 0.0882, 0.0882]))).toBeCloseTo(0.7, 6);
    expect(pace(said([0.126, 0.126, 0.126, 0.189, 0.189, 0.189]))).toBeCloseTo(1.25, 6);
  });
  it("keeps the pace within 0.5 to 2", () => {
    expect(pace(said([1, 1, 1, 1, 1]))).toBe(2);
    expect(pace(said([0.02, 0.02, 0.02, 0.02, 0.02]))).toBe(0.5);
  });
  it("knows no pace from fewer than five words, other Speakers' words or words nobody placed yet", () => {
    expect(pace(said([0.189, 0.189, 0.189, 0.189]))).toBe(1);
    expect(pace(said([0.189, 0.189, 0.189, 0.189, 0.189], { speaker: "t" }))).toBe(1);
    expect(pace([...said([0.189, 0.189, 0.189, 0.189]), { ...said([0.189])[0], id: "typed", start: 90, end: 90.189, added: true }])).toBe(1);
  });
});

describe("several words typed over one: where they end", () => {
  // "ja mein mein ja" weighs 2 + 3 + 3 + 2: 0.63 s.
  const TEXT = "ja mein mein ja";
  const es = (start: number, end: number, next = 5) => cdoc(cw("es", "speaker_0", start, end), cw("n", "speaker_0", next, next + 1), cw("x", "speaker_1", 1.1, 1.5));
  const typed = (d: Doc) => d.words.filter((w) => w.added);
  const range = (d: Doc) => [typed(d)[0].start, lastOf(typed(d)).end];
  const replace = (d: Doc, playhead: number | null = null, duration = 10) => editWord(d, "es", TEXT, duration, playhead);

  it("at their natural length, each by its own, when the old word was much shorter", () => {
    const d = replace(es(1, 1.05));
    expect(typed(d).map((w) => [w.text, w.start, w.end])).toEqual([["ja", 1, 1.126], ["mein", 1.126, 1.315], ["mein", 1.315, 1.504], ["ja", 1.504, 1.63]]);
    expect(d.words.map((w) => w.start)).toEqual(d.words.map((w) => w.start).sort((a, b) => a - b));
  });
  it("at the old word's end when that is later", () => {
    expect(typed(replace(es(1, 3))).map((w) => [w.start, w.end])).toEqual([[1, 1.4], [1.4, 2], [2, 2.6], [2.6, 3]]);
  });
  it("at a playhead past the old word, whether that is more or less than the text needs", () => {
    expect(range(replace(es(1, 1.2), 2))).toEqual([1, 2]);
    expect(range(replace(es(1, 1.2), 1.4))).toEqual([1, 1.4]);
    expect(range(replace(es(1, 3), 3.2))).toEqual([1, 3]); // 2.2 s are too long for them
    expect(range(replace(es(1, 2), 2.2))).toEqual([1, 2.2]);
  });
  it("without the playhead when it is before the word, inside it or where the word's playback stopped", () => {
    for (const playhead of [0, 0.99, 1, 1.1, 1.2, 1.25, 1.3]) expect(range(replace(es(1, 1.2), playhead))).toEqual([1, 1.63]);
    expect(range(replace(es(1, 1.2), 1.301))).toEqual([1, 1.301]);
  });
  it("without the playhead when it is over twice the natural length away", () => {
    expect(range(replace(es(1, 1.2), 2.26))).toEqual([1, 2.26]);
    for (const playhead of [2.27, 4, 9]) expect(range(replace(es(1, 1.2), playhead))).toEqual([1, 1.63]);
  });
  it("at the Speaker's next word at the latest, wherever the playhead is", () => {
    for (const playhead of [null, 1.9]) {
      const d = replace(es(1, 1.2, 1.4), playhead);
      expect(range(d)).toEqual([1, 1.4]);
      expect(at(d, "n")).toMatchObject({ start: 1.4, end: 2.4 });
    }
  });
  it("at the clip's end at the latest", () => {
    expect(range(replace(cdoc(cw("es", "speaker_0", 9.5, 9.7)), null, 10))).toEqual([9.5, 10]);
  });
  it("20 ms for each word later when there is no room at all, shifting only the Speaker's next words", () => {
    const d = replace(cdoc(cw("es", "speaker_0", 1, 1.05), cw("n", "speaker_0", 1.05, 1.25), cw("m", "speaker_0", 1.26, 1.5), cw("far", "speaker_0", 2, 3), cw("x", "speaker_1", 1.06, 1.5)));
    expect(typed(d).map((w) => [w.start, w.end])).toEqual([[1, 1.02], [1.02, 1.04], [1.04, 1.06], [1.06, 1.08]]);
    expect(at(d, "n")).toMatchObject({ start: 1.08, end: 1.28 });
    expect(at(d, "m")).toMatchObject({ start: 1.28, end: 1.52 });
    for (const [id, start] of [["far", 2], ["x", 1.06]] as const) expect(at(d, id).start).toBe(start);
    expect(firstClash(d.words)).toBe(null);
  });
  it("later for a slow Speaker", () => {
    const slow = [6, 7, 8, 9, 10].map((t) => ({ ...cw(`s${t}`, "speaker_0", t, t + 0.189), text: "ja" }));
    expect(range(replace(cdoc(cw("es", "speaker_0", 1, 1.05), ...slow), null, 20))[1]).toBeCloseTo(1.945, 3);
  });
  it("where the old word did when it is only one", () => {
    expect(at(editWord(es(1, 1.05), "es", "Nierenwerte", 10, 1.4), "es")).toMatchObject({ text: "Nierenwerte", start: 1, end: 1.05 });
  });
});

describe("typedRange (what is selected after typing)", () => {
  const d = cdoc(cw("a1", "speaker_0", 1, 2), cw("b1", "speaker_1", 1.1, 1.3), cw("a2", "speaker_0", 5, 6));
  const texts = (after: Doc, edited?: string) => {
    const ids = selectedIds(after.words, typedRange(d, after, edited));
    return after.words.filter((w) => ids.has(w.id)).map((w) => w.text).join(" ");
  };
  it("is exactly the new words after each of the four edits, not another Speaker's among them", () => {
    expect(texts(editWord(d, "a1", "ja mein ja"), "a1")).toBe("ja mein ja");
    expect(texts(editWord(d, "a1", "ja"), "a1")).toBe("ja");
    expect(texts(insertAfter(d, "a1", "ja mein", 10))).toBe("ja mein");
    expect(texts(insertAfter(d, "a1", "ja", 10))).toBe("ja");
    expect(texts(drawWord(d, "speaker_0", 3, 4, 10, "ja mein"))).toBe("ja mein");
    expect(texts(insertLine(d, "speaker_1", "ja mein", 2, 10))).toBe("ja mein");
  });
  it("can be stretched as it is, and stretching places the words", () => {
    const edits: [Doc, string?][] = [
      [editWord(d, "a1", "ja mein"), "a1"],
      [insertAfter(d, "a1", "ja mein", 10)],
      [drawWord(d, "speaker_0", 3, 4, 10, "ja mein")],
      [insertLine(d, "speaker_1", "ja mein", 2, 10)],
    ];
    for (const [next, edited] of edits) {
      const ids = [...selectedIds(next.words, typedRange(d, next, edited))];
      const [start, end] = [at(next, ids[0]).start, at(next, ids[1]).end];
      const longer = stretchWords(next, ids, RETIME.END, end + 0.5, 10);
      expect([at(longer, ids[0]).start, at(longer, ids[1]).end]).toEqual([start, ms(end + 0.5)]);
      expect(longer.words.some((w) => w.added)).toBe(false);
    }
  });
  it("is none when the word was deleted", () => {
    expect(typedRange(d, editWord(d, "a1", ""), "a1")).toBe(null);
  });
  it("goes with one undo", () => {
    for (const next of [editWord(d, "a1", "ja mein"), insertAfter(d, "a1", "ja mein", 10), drawWord(d, "speaker_0", 3, 4, 10, "ja mein"), insertLine(d, "speaker_1", "ja mein", 2, 10)])
      expect(undo(record(startSession(d), next)).doc).toBe(d);
  });
});

describe("the Mic's Speaker (label `mic`)", () => {
  const speaker = (label: string) => ({ label, name: null, personId: null, status: "anonymous" as const, score: null, hasVoice: false });
  const clip = (...labels: string[]) =>
    fromTranscript({
      language: "en",
      speakers: labels.map(speaker),
      words: labels.map((l, i) => ({ text: l, start: i, end: i + 0.5, speaker: l, logprob: -0.1, unsure: false })),
      correction: null,
    } as unknown as ClipTranscript);

  it("is the first Speaker, whatever the others are", () => {
    expect(speakerLabels(clip("speaker_2", "mic", "speaker_1"))).toEqual(["mic", "speaker_1", "speaker_2"]);
    expect(speakerLabels(clip("speaker_0", "mic"))).toEqual(["mic", "speaker_0"]);
  });

  it("leaves `speaker_1` to the Speaker added next to it alone, as Fireshare's editor does", () => {
    expect(speakerLabels(addSpeaker(clip("mic")))).toEqual(["mic", "speaker_1"]);
    expect(speakerLabels(addSpeaker(addSpeaker(clip("mic"))))).toEqual(["mic", "speaker_1", "speaker_2"]);
  });

  it("counts on from the highest number when there are others", () => {
    expect(nextLabel(clip("mic", "speaker_3"))).toBe("speaker_4");
  });

  it("still counts as one of the clip's once it is merged away", () => {
    const d = clip("mic", "speaker_0");
    expect(nextLabel(mergeSpeakers(d, "speaker_0", "mic", null))).toBe("speaker_1");
  });

  it("changes no label of a clip without it", () => {
    expect(nextLabel(clip())).toBe("speaker_0");
    expect(nextLabel(clip("speaker_0"))).toBe("speaker_1");
  });
});
