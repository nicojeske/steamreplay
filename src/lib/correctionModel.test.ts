import { describe, expect, it } from "vitest";
import type { ClipTranscript } from "../bindings";
import {
  acceptAll,
  addSpeaker,
  buildTurns,
  canUndo,
  currentWordId,
  editWord,
  fromTranscript,
  isAddedInEditor,
  mergeSpeakers,
  moveBoundary,
  moveWords,
  nextLabel,
  record,
  saveRoute,
  setPerson,
  speakerLabels,
  splitWords,
  textOnBlur,
  startSession,
  suggestionFor,
  suggestionsOf,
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
