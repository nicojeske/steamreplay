import { commands, type GuessedPerson, type Segment, type Tag } from "../bindings";
import { videoStart } from "../state/videoStart";
import { unwrap } from "./ipc";

/** What a clip plays of its recording: the range its people are guessed in. `offsetS`: the video start its times are of. */
export type ClipRange = { recording: string; offsetS: number; segments: readonly Segment[] };

/** The range of a clip of `recording`, with `segments` as the stores have them now. */
export const clipRange = (recording: string, segments: readonly Segment[]): ClipRange => ({ recording, offsetS: videoStart(recording), segments });

/**
 * What the people picker reads for its starting ticks: the people of the last approval or upload,
 * and those guessed in `range`. The guesses come from the cache only, never from Fireshare; without
 * a known range there are none. Neither read can fail: a picker that can't read one starts without it.
 */
export async function loadPeople(range: ClipRange | null): Promise<{ last: string[]; guessed: GuessedPerson[] }> {
  const [last, guessed] = await Promise.all([
    unwrap(commands.getFireshareLastPeople()).catch((): string[] => []),
    range
      ? unwrap(commands.getGuessedPeople(range.recording, range.offsetS, [...range.segments])).catch((): GuessedPerson[] => [])
      : [],
  ]);
  return { last, guessed };
}

/**
 * The tag names a people picker starts with ticked. The offered tags that match a guessed person
 * (by tag id, or failing that by name), else the offered tags named in `last` (the people of the
 * last approval or upload). A guessed person whose tag isn't offered is dropped.
 */
export function initialPeople(
  offered: readonly Tag[],
  guessed: readonly GuessedPerson[],
  last: readonly string[],
): string[] {
  const names = (matches: (t: Tag) => boolean) =>
    offered.filter(matches).map((t) => t.name);
  const fromGuesses = names((t) =>
    guessed.some((g) =>
      offered.some((o) => o.id === g.tagId) ? t.id === g.tagId : t.name === g.name,
    ),
  );
  return fromGuesses.length > 0 ? fromGuesses : names((t) => last.includes(t.name));
}

/** The tag a number key toggles: `1`–`9` name the first nine offered tags. */
export function tagOfKey(offered: readonly Tag[], key: string): Tag | undefined {
  return /^[1-9]$/.test(key) ? offered[Number(key) - 1] : undefined;
}
