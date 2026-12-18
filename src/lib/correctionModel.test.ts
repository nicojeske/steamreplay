import { describe, expect, it } from "vitest";
import type { ClipTranscript } from "../bindings";
import {
  buildTurns,
  canUndo,
  currentWordId,
  editWord,
  fromTranscript,
  record,
  speakerLabels,
  startSession,
  toSave,
  undo,
  unsureWord,
  type Doc,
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
  correction: null,
};

const doc = fromTranscript(transcript);
const texts = (d: Doc) => d.words.map((w) => w.text);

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
  it("inserts extra words into the gap after the word, sharing it evenly", () => {
    const d = editWord(doc, "w1", "world and more");
    expect(toSave(d).words).toEqual([
      { text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 },
      { text: "world", start: 0.6, end: 1, speaker: "speaker_0", logprob: null },
      { text: "and", start: 1, end: 2, speaker: "speaker_0", logprob: null },
      { text: "more", start: 2, end: 3, speaker: "speaker_0", logprob: null },
      { text: "hi", start: 3, end: 3.4, speaker: "speaker_1", logprob: -0.2 },
    ]);
    expect(d.words.filter((w) => w.unsure)).toEqual([]);
    expect(new Set(d.words.map((w) => w.id)).size).toBe(5);
  });
  it("gives inserted words after the last word 0.3 s each", () => {
    const d = editWord(doc, "w2", "hi there");
    expect(toSave(d).words[3]).toEqual({ text: "there", start: 3.4, end: 3.7, speaker: "speaker_1", logprob: null });
  });
  it("keeps the edited word untouched when only words are added after it", () => {
    const d = editWord(doc, "w0", "hello there");
    expect(toSave(d).words[0]).toEqual({ text: "hello", start: 0, end: 0.5, speaker: "speaker_0", logprob: -0.1 });
    expect(toSave(d).words[1]).toEqual({ text: "there", start: 0.5, end: 0.6, speaker: "speaker_0", logprob: null });
  });
  it("gives every inserted word an id of its own, also over several edits", () => {
    const d = editWord(editWord(doc, "w0", "hello there"), "w2", "hi you");
    expect(new Set(d.words.map((w) => w.id)).size).toBe(d.words.length);
  });
  it("changes nothing for a word that is gone", () => {
    expect(editWord(doc, "w9", "x")).toBe(doc);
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

describe("currentWordId", () => {
  it("is the last word that has started, until 1 s after it ends", () => {
    expect(currentWordId(doc.words, -1)).toBe(null);
    expect(currentWordId(doc.words, 0.55)).toBe("w0");
    expect(currentWordId(doc.words, 0.6)).toBe("w1");
    expect(currentWordId(doc.words, 1.9)).toBe("w1");
    expect(currentWordId(doc.words, 2.1)).toBe(null);
    expect(currentWordId(doc.words, 3.2)).toBe("w2");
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
