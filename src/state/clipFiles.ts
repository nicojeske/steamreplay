import { commands, type ClipOf } from "../bindings";
import { failedTo } from "../lib/failure";
import { unwrap, type Result } from "../lib/ipc";
import { useHighlights } from "./highlights";
import { toast } from "./toasts";

/** Runs `command` for the open recording's `of`, whose file Rust finds; whether it worked. A failure is a toast that says `what` could not be done. */
async function withFile(command: (recording: string, of: ClipOf) => Promise<Result<null>>, of: ClipOf, what: string): Promise<boolean> {
  const { id: recording } = useHighlights.getState();
  if (!recording) return false;
  try {
    await unwrap(command(recording, of));
    return true;
  } catch (e) {
    toast.error(failedTo(what, e));
    return false;
  }
}

/** What the file of `of`, called `title`, is in an error. */
const called = (of: ClipOf, title: string) => (of.kind === "gag" ? `the video of “${title}”` : `“${title}”`);

/** Plays a kept highlight's clip or a gag's video in the system's video player. */
export const playClip = (of: ClipOf, title: string) => withFile(commands.playClip, of, `play ${called(of, title)}`);

export const showClipInFolder = (of: ClipOf, title: string) => withFile(commands.showClipInFolder, of, `show ${called(of, title)} in its folder`);

/** Puts the file itself on the clipboard, for pasting it into a chat or a file manager. */
export async function copyClip(of: ClipOf, title: string) {
  if (await withFile(commands.copyClip, of, `copy ${called(of, title)}`)) toast.info(of.kind === "gag" ? "Video copied" : "Clip copied");
}
