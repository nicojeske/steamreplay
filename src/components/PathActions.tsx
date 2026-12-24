import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Copy, FolderOpen, Play } from "lucide-react";
import type { ClipOf } from "../bindings";
import { copyClip, playClip, showClipInFolder } from "../state/clipFiles";
import { copyFile } from "../state/exports";
import { toast } from "../state/toasts";
import { IconButton } from "./ui/Button";

/** "Show in folder" and "Copy file" for an exported clip. */
export function PathActions({ path }: { path: string }) {
  return <FileButtons onShow={() => void revealItemInDir(path).catch(toast.error)} onCopy={() => void copyFile(path)} />;
}

/** "Play", "Show in folder" and "Copy file" for a kept highlight's clip or a gag's video. */
export function ClipActions({ of }: { of: ClipOf }) {
  return <FileButtons onPlay={() => void playClip(of)} onShow={() => void showClipInFolder(of)} onCopy={() => void copyClip(of)} />;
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
