import type { GuessedPerson, Tag } from "../bindings";

/**
 * The tag names the approve picker starts with ticked. The offered tags that match a guessed
 * person (by tag id, or failing that by name), else the offered tags named in `last` (the people
 * of the last approval). A guessed person whose tag isn't offered is dropped.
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
