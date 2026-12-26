import { useCallback, useEffect } from "react";
import { sentence } from "../../lib/failure";
import { errorDetails, errorMessage, Failure } from "../../lib/ipc";
import { clipSoundUrl } from "../../lib/replay";
import { useShortcut } from "../../lib/shortcuts";
import { soundFrom, type Sound } from "./loopRound";
import { bindLoopSound, setLoop, useClipPlayback } from "./playback";

/** The sound of the clip file at `path` from second `from` to `to`; shorter at the clip's end. */
async function loadSound(path: string, from: number, to: number): Promise<Sound> {
  const [a, b] = [Math.floor(from * 1000), Math.ceil(to * 1000)];
  const res = await fetch(clipSoundUrl(path, a, b));
  if (!res.ok) throw new Failure("The clip's sound could not be read", `${res.status} ${await res.text()}`);
  return soundFrom(await res.arrayBuffer(), a / 1000);
}

type Args = {
  /** The clip's file, whose sound repeats; `null`: not on this PC (yet). */
  file: string | null;
  /** Why there can be no loop now. */
  noLoop: string | undefined;
  selectedWords: number;
  /** Says why switching it on did nothing yet. */
  setFlash: (message: string) => void;
};

/** The loop of the clip editor and its key: off in every clip until it is switched on. Returns what the button does. */
export function useClipLoop({ file, noLoop, selectedWords, setFlash }: Args): () => void {
  useEffect(() => {
    if (!file) return;
    bindLoopSound({
      load: (from, to) => loadSound(file, from, to),
      onFail: (e) => {
        console.warn(`no loop for ${file}: ${errorDetails(e) ?? errorMessage(e)}`);
        setFlash(sentence(`No loop: ${errorMessage(e)}`));
      },
    });
    return () => bindLoopSound(null);
  }, [file, setFlash]);
  useEffect(() => () => setLoop(false), []);
  const toggle = useCallback(() => {
    const on = !useClipPlayback.getState().loop;
    if (on && noLoop) return setFlash(sentence(`No loop: ${noLoop}`));
    setLoop(on);
    if (on && selectedWords === 0) setFlash("Select words to loop them");
  }, [noLoop, selectedWords, setFlash]);
  // A held key would switch it on and off.
  useShortcut("clipLoop", (e) => {
    if (!e.repeat) toggle();
  });
  return toggle;
}
