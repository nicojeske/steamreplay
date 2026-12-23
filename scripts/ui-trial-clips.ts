// PROTOTYPE (#143), throwaway. Five made-up clips of the hour recording, on the fake Fireshare, with transcripts to review.
import { readFileSync, writeFileSync } from "node:fs";
import type { Clip, FireshareMock, Speaker, Word } from "./fireshare-mock.ts";

/** `[second, speaker, text]`; a `*` before a word: Scribe was unsure. */
type Line = [at: number, speaker: number, text: string];
type Who = ["ana" | "ben" | "cem" | "dora" | null, score?: number];
type FakeClip = { title: string; seconds: number; who: Who[]; lines: Line[]; laughter?: [number, number][]; state?: Clip["reviewState"]; scribe?: Clip["scribe"]; corrected?: boolean };

const PERSON = { ana: [1, "Ana"], ben: [2, "Ben"], cem: [3, "Cem"], dora: [4, "Dora"] } as const;

export const CLIPS: FakeClip[] = [
  {
    title: "How Ben got banned from the chess club",
    seconds: 45,
    who: [["ana"], ["ben"], ["cem", 0.79], [null], ["dora", 0.64]],
    lines: [
      [0.6, 0, "Okay but you never told us why they threw you out."],
      [3.6, 1, "They did not throw me out. They asked me to *reconsider my membership."],
      [7.9, 2, "That is throwing you out."],
      [9.0, 0, "That is so throwing you out!"],
      [11.0, 1, "So there is this guy, *Reinhold, and he always hums when he is winning."],
      [15.2, 1, "Always the same song. And I started humming *back."],
      [18.3, 4, "Oh no."],
      [19.1, 1, "In a different *key."],
      [20.6, 0, "Ben!"],
      [21.0, 2, "No, no, no, you did not."],
      [23.4, 1, "And then the whole second row joined in and somebody brought a *kazoo."],
      [27.6, 3, "A what?"],
      [28.3, 1, "A kazoo! To a chess tournament! I was not even the one with the kazoo!"],
      [32.6, 2, "But you knew the one with the kazoo."],
      [34.7, 1, "I had met him, yes."],
      [36.4, 4, "He gave you the kazoo, did he not?"],
      [38.6, 1, "I may have been holding it when the *arbiter came."],
      [42.4, 0, "I cannot breathe."],
    ],
    laughter: [[9.8, 11.0], [20.2, 23.6], [30.8, 33.0], [41.4, 44.8]],
  },
  {
    title: "Everyone loses it over the goblin's hat",
    seconds: 24,
    who: [["ana"], ["ben", 0.83], ["cem"]],
    lines: [
      [0.5, 0, "Wait, look at his hat. Look at the hat."],
      [3.4, 1, "Why is it *bigger than him?"],
      [5.2, 2, "It has a *second hat on it."],
      [7.8, 0, "There is a tiny goblin in the hat!"],
      [10.4, 1, "He is wearing a hat as well!"],
      [13.0, 2, "It is hats all the way down."],
      [17.5, 0, "I want that *hat."],
    ],
    laughter: [[9.6, 12.8], [14.8, 21.5]],
    corrected: true,
  },
  {
    title: "Boss dies to a chicken",
    seconds: 32,
    who: [["ana"], ["ben"], [null], ["dora", 0.71]],
    lines: [
      [0.8, 1, "He has four percent, four percent, nobody *die."],
      [4.0, 0, "I am out of arrows."],
      [5.4, 3, "I am out of everything."],
      [7.0, 1, "Somebody hit him with something!"],
      [9.6, 2, "Is that a chicken?"],
      [11.2, 0, "Why is there a chicken in the *arena?"],
      [14.0, 1, "The chicken got him."],
      [15.5, 3, "THE CHICKEN GOT HIM!"],
      [21.0, 0, "We are telling *nobody how we did this."],
    ],
    laughter: [[16.8, 26.0]],
  },
  {
    title: "It was open the entire time",
    seconds: 13,
    who: [["cem"], ["ana"]],
    lines: [[0.6, 0, "It was open."], [2.4, 0, "It was open the *entire time."], [5.0, 1, "Forty minutes, Cem. Forty minutes."]],
    laughter: [[7.6, 12.0]],
  },
  { title: "Last-second save", seconds: 18, who: [["ben"], ["ana"]], lines: [[1, 0, "Got it, got it, got it!"], [4, 1, "How did you get that?"]], state: "reviewed" },
  { title: "The merchant's sales pitch", seconds: 31, who: [], lines: [], scribe: "failed", state: null },
];

const idOf = (i: number) => `${i + 1}`.repeat(32);
const label = (i: number) => `speaker_${i}`;

function wordsOf(lines: Line[]): Word[] {
  return lines.flatMap(([at, who, text]) => {
    let t = at;
    return text.split(" ").map((raw) => {
      const word = raw.replace("*", "");
      const start = t;
      const end = start + 0.09 + word.length * 0.036;
      t = end + 0.035;
      const unsure = raw.startsWith("*");
      return { text: word, start: +start.toFixed(2), end: +end.toFixed(2), speaker: label(who), logprob: unsure ? -2.2 : -0.1, unsure };
    });
  });
}

/** 16-bit mono noise that is loud where somebody speaks, and louder where they laugh. */
function sound(words: Word[], laughs: [number, number][], seconds: number, file: string) {
  const rate = 16000;
  const pcm = Buffer.alloc(44 + seconds * rate * 2);
  pcm.write("RIFF", 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(pcm.length - 44, 40);
  const loud = new Float32Array(seconds * 100).fill(0.03);
  for (const w of words) for (let i = Math.floor(w.start * 100); i < w.end * 100 && i < loud.length; i++) loud[i] = 0.3 + 0.2 * Math.sin((Math.PI * (i / 100 - w.start)) / (w.end - w.start));
  for (const [a, b] of laughs) for (let i = Math.floor(a * 100); i < b * 100 && i < loud.length; i++) loud[i] = Math.max(loud[i], 0.45 + 0.3 * Math.abs(Math.sin(i / 7)));
  let [seed, last, level] = [7, 0, 0];
  for (let i = 0; i < seconds * rate; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    level += (loud[Math.min(loud.length - 1, Math.floor((i / rate) * 100))] - level) * 0.01;
    last = last * 0.7 + (seed / 0x7fffffff - 0.5) * 0.6;
    pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(last * level * 32767))), 44 + i * 2);
  }
  writeFileSync(file, pcm);
}

type Rec = { title: string; clip?: string; fireshareUrl?: string };

/** Gives the kept highlights named in `CLIPS` a real clip file, a share link and a transcript on the mock. */
export function seedClips(recordsFile: string, footage: string, fireshare: FireshareMock, ffmpeg: (...args: string[]) => void) {
  const stored = JSON.parse(readFileSync(recordsFile, "utf8")) as { records: Rec[] };
  CLIPS.forEach((c, i) => {
    const rec = stored.records.find((r) => r.title === c.title);
    if (!rec?.clip) throw new Error(`no kept highlight ${c.title}`);
    const words = wordsOf(c.lines);
    const laughs = c.laughter ?? [];
    const wav = `${rec.clip}.wav`;
    sound(words, laughs, c.seconds, wav);
    ffmpeg("-ss", `${40 + i * 90}`, "-t", `${c.seconds}`, "-i", footage, "-i", wav, ..."-map 0:v -map 1:a -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30 -c:a aac -movflags +faststart".split(" "), rec.clip);
    rec.fireshareUrl = `${fireshare.url}/w/${idOf(i)}`;
    const speakers: Speaker[] = c.who.map(([p, score], k) => ({
      label: label(k),
      name: p ? PERSON[p][1] : null,
      person_id: p ? PERSON[p][0] : null,
      status: !p ? "anonymous" : score ? "suggested" : "confirmed",
      score: score ?? null,
      has_voice: true,
    }));
    const transcript = c.scribe === "failed" ? null : { language: "en", speakers, words };
    const now = "2026-12-22T22:41:00Z";
    fireshare.clips.set(idOf(i), {
      title: c.title,
      duration: c.seconds,
      scribe: c.scribe ?? "done",
      transcript,
      laughter: laughs.map(([start, end]) => ({ start, end })),
      reviewState: c.state === undefined ? "awaiting_review" : c.state,
      correction: c.corrected && transcript ? { meta: { id: `c9${i}`, created_at: now, saved_by: { username: "ana" }, saved_at: now }, transcript } : null,
      editable: true,
    });
  });
  writeFileSync(recordsFile, JSON.stringify(stored, null, 2));
}
