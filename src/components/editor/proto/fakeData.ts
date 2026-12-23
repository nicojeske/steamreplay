// PROTOTYPE (#140), throwaway. Made-up moments and exports for an hour-long recording.
// Used by the timeline variants and by `scripts/ui-trial-library.ts`, so the audio is loud where the moments are.

export const HOUR_S = 3600;

export function prng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind = "funny" | "hype" | "fail" | "story" | "other";
type Span = { startS: number; endS: number };
export type FakeSuggestion = { segments: Span[]; kind: Kind; title: string; reason: string; rank: number; quote?: string; status: "suggested" | "kept" | "ignored"; gag?: number };

const s = (startS: number, endS: number): Span => ({ startS, endS });
const f = (segments: Span[], kind: Kind, title: string, rank: number, status: FakeSuggestion["status"] = "suggested", gag?: number): FakeSuggestion => ({
  segments, kind, title, rank, status, gag, reason: "Everybody talks at once, then a long shared laugh.",
});

export const GAGS = ["The goblin's hat", "Who left the door open?"];
export const HOUR_SUGGESTIONS: FakeSuggestion[] = [
  f([s(95, 118)], "story", "The breakup on the bridge", 3, "kept"),
  f([s(190, 214)], "funny", "Everyone loses it over the goblin's hat", 5, "kept", 0),
  f([s(236, 249)], "fail", "Falls into the well", 2),
  f([s(262, 270)], "fail", "Falls into the well again", 3),
  f([s(410, 436), s(470, 492)], "funny", "The password nobody remembers", 4, "suggested", 1),
  f([s(610, 628)], "hype", "Last-second save", 4, "kept"),
  f([s(655, 660)], "other", "Strange noise", 1, "ignored"),
  f([s(760, 792)], "funny", "Boss dies to a chicken", 5, "kept"),
  f([s(905, 925)], "funny", "Hat, again", 4, "suggested", 0),
  f([s(1010, 1022), s(1041, 1053), s(1098, 1115)], "funny", "Three tries at one jump", 3),
  f([s(1130, 1148)], "hype", "Clears it on the fourth", 4),
  f([s(1320, 1365)], "story", "How Ben got banned from the chess club", 5, "kept"),
  f([s(1490, 1502)], "fail", "Wrong lever", 2),
  f([s(1506, 1519)], "funny", "It was open the entire time", 5, "kept", 1),
  f([s(1525, 1541)], "funny", "Cem blames the door", 3, "suggested", 1),
  f([s(1700, 1730)], "hype", "Bridge holds with one plank", 3),
  f([s(1905, 1921)], "other", "Dora's microphone turns into a robot", 3),
  f([s(2040, 2071)], "funny", "The merchant's sales pitch", 4, "kept"),
  f([s(2210, 2222)], "fail", "Sells the only sword", 4),
  f([s(2240, 2262)], "funny", "Buying the sword back for triple", 5),
  f([s(2480, 2496)], "funny", "The hat is on fire", 4, "kept", 0),
  f([s(2655, 2663)], "other", "Someone's cat", 2, "ignored"),
  f([s(2790, 2822)], "story", "The map was upside down", 4),
  f([s(2990, 3004), s(3040, 3066)], "hype", "Final push, second phase", 4),
  f([s(3090, 3121)], "hype", "Nobody has any health left", 5, "kept"),
  f([s(3128, 3140)], "fail", "Celebrates into the lava", 5),
  f([s(3300, 3322)], "funny", "The hat gets a funeral", 5, "suggested", 0),
  f([s(3455, 3490)], "story", "Plans for next week", 2),
];

export type FakeMoment = Span & { score: number };

/** Best first. `laughs`: 34 around the suggestions; `loud`: 200, what the list has while laughs are still being found. */
export function fakeMoments(kind: "laughs" | "loud"): FakeMoment[] {
  const r = prng(kind === "laughs" ? 7 : 7);
  const near = HOUR_SUGGESTIONS.flatMap((x) => x.segments).slice(0, 34).map(({ endS }) => {
    const len = 3 + r() * 9;
    return { startS: endS - len, endS: endS + 1, score: 6 + r() * 8 };
  });
  const more = Array.from({ length: 165 }, () => {
    const at = r() * (HOUR_S - 20) + 5;
    return { startS: at, endS: at + 1.5 + r() * 6, score: 1 + r() * 6 };
  });
  const all = kind === "laughs" ? near : [...near, ...more];
  return all.sort((a, b) => b.score - a.score);
}

/** `[start, end, name, shared, progress]`: an export that is still running has a progress. */
export const HOUR_EXPORTS: [Span[], string | null, boolean, number | null][] = [
  [[s(188, 215)], "Goblin hat", true, null],
  [[s(405, 495)], null, false, null],
  [[s(1318, 1366)], "Chess club", true, null],
  [[s(1500, 1545)], "The door", false, null],
  [[s(1504, 1520)], null, false, null],
  [[s(3088, 3142)], "Finale", true, null],
  [[s(2205, 2224), s(2238, 2263)], "Sword trade", false, 0.4],
];
