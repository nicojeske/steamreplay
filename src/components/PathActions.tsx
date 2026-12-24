import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Copy, FolderOpen, Play } from "lucide-react";
import type { ClipOf } from "../bindings";
import { copyClip, playClip, showClipInFolder } from "../state/clipFiles";
import { copyFile } from "../state/exports";
import { toast } from "../state/toasts";
import { IconButton } from "./ui/Button";

/** "Show in folder" and "Copy file" for the exported clip called `name`. */
export function PathActions({ path, name }: { path: string; name: string }) {
  return <FileButtons onShow={() => void revealItemInDir(path).catch(toast.error)} onCopy={() => void copyFile(path, name)} />;
}

/** "Play", "Show in folder" and "Copy file" for the clip of the kept highlight or the video of the gag called `title`. */
export function ClipActions({ of, title }: { of: ClipOf; title: string }) {
  return <FileButtons onPlay={() => void playClip(of, title)} onShow={() => void showClipInFolder(of, title)} onCopy={() => void copyClip(of, title)} />;
}

function FileButtons({ onPlay, onShow, onCopy }: { onPlay?: () => void; onShow: () => void; onCopy: () => void }) {
  return (
    <span className="path-actions">
      {onPlay && <IconButton label="Play in the video player" size="sm" icon={<Play size={15} />} onClick={onPlay} />}
      <IconButton label="Show in folder" size="sm" icon={<FolderOpen size={15} />} onClick={onShow} />
      <IconButton label="Copy file" size="sm" icon={<Copy size={15} />} onClick={onCopy} />
    </span>
  );
}
