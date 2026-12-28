// What the approve picker and the upload dialog share: what they pick from and who starts ticked.
import { useEffect, useMemo, useState } from "react";
import { commands, type FolderRule, type Game, type GuessedPerson, type Tag } from "../../bindings";
import { initialPeople, loadPeople, tagOfKey, type ClipRange } from "../../lib/approvePeople";
import { errorMessage, unwrap } from "../../lib/ipc";
import { useFireshare } from "../../state/fireshare";

/**
 * The server's tags, games and folder rules, what the starting people come from (`loadPeople`) and
 * the Fireshare game remembered for the Steam game, loaded in the background.
 */
export type PickerOptions =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      tags: Tag[];
      games: Game[];
      folderRules: FolderRule[];
      last: string[];
      guessed: GuessedPerson[];
      remembered: number | null;
    };

const LOADING: PickerOptions = { status: "loading" };

/**
 * Loads once `connected`. `clip` is what the upload will play, the same object for the picker's
 * whole life. A new `reload` number reads the server's games and tags again.
 */
export function usePickerOptions(connected: boolean, gameName: string, clip: ClipRange | null, reload = 0): PickerOptions {
  const loadOptions = useFireshare((s) => s.loadOptions);
  const [loaded, setLoaded] = useState<{ reload: number; options: PickerOptions } | null>(null);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    const settle = (options: PickerOptions) => current && setLoaded({ reload, options });
    Promise.all([
      loadOptions(reload > 0),
      loadPeople(clip),
      unwrap(commands.getFireshareGame(gameName, clip?.recording ?? null)).catch(() => null),
    ]).then(
      ([{ tags, games, folderRules }, people, remembered]) =>
        settle({ status: "ready", tags, games, folderRules, ...people, remembered }),
      (e: unknown) => settle({ status: "error", message: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [connected, loadOptions, gameName, clip, reload]);
  return loaded?.reload === reload ? loaded.options : LOADING;
}

/** The ticked people: the starting ones until the dev toggles one. */
export function usePeopleSelection(options: PickerOptions) {
  /** `null`: nothing toggled yet, so the starting people stand. */
  const [picked, setPicked] = useState<string[] | null>(null);
  const starting = useMemo(
    () => (options.status === "ready" ? initialPeople(options.tags, options.guessed, options.last) : []),
    [options],
  );
  const toggle = (name: string) =>
    setPicked((current) => {
      const now = current ?? starting;
      return now.includes(name) ? now.filter((n) => n !== name) : [...now, name];
    });
  /** Toggles the person a number key stands for; other keys do nothing. */
  const toggleKey = (key: string) => {
    const tag = options.status === "ready" ? tagOfKey(options.tags, key) : undefined;
    if (tag) toggle(tag.name);
  };
  return { selected: picked ?? starting, toggle, toggleKey };
}
