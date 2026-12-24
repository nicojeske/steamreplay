import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Copy, FolderOpen } from "lucide-react";
import { copyFile } from "../state/exports";
import { toast } from "../state/toasts";
import { IconButton } from "./ui/Button";

/** "Show in folder" and "Copy file" for a clip. */
export function PathActions({ path }: { path: string }) {
  return (
    <span className="path-actions">
      <IconButton label="Show in folder" size="sm" icon={<FolderOpen size={15} />} onClick={() => revealItemInDir(path).catch(toast.error)} />
      <IconButton label="Copy file" size="sm" icon={<Copy size={15} />} onClick={() => void copyFile(path)} />
    </span>
  );
}
