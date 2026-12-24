import { commands, type ClipOf } from "../bindings";
import { unwrap, type Result } from "../lib/ipc";
import { useHighlights } from "./highlights";
import { toast } from "./toasts";

/** Runs `command` for the open recording's `of`, whose file Rust finds; whether it worked. A failure is a toast. */
async function withFile(command: (recording: string, of: ClipOf) => Promise<Result<null>>, of: ClipOf): Promise<boolean> {
  const { id: recording } = useHighlights.getState();
  if (!recording) return false;
  try {
    await unwrap(command(recording, of));
    return true;
  } catch (e) {
    toast.error(e);
    return false;
  }
}

/** Plays a kept highlight's clip or a gag's video in the system's video player. */
export const playClip = (of: ClipOf) => withFile(commands.playClip, of);

export const showClipInFolder = (of: ClipOf) => withFile(commands.showClipInFolder, of);

/** Puts the file itself on the clipboard, for pasting it into a chat or a file manager. */
export async function copyClip(of: ClipOf) {
  if (await withFile(commands.copyClip, of)) toast.info(of.kind === "gag" ? "Video copied" : "Clip copied");
}
