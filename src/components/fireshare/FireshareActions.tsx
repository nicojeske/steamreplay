import { CloudUpload, ExternalLink, Link } from "lucide-react";
import type { ClipRange } from "../../lib/approvePeople";
import { requestUpload } from "../../state/exports";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { copyLink, openLink } from "../../state/links";
import { IconButton } from "../ui/Button";

type Props = {
  path: string;
  url: string | null;
  gameName: string;
  defaultTitle: string;
  /** What the file plays, when known. */
  clip: ClipRange | null;
};

/** "Copy link" and "Open" once a file is on Fireshare, else "Upload to Fireshare" (when set up). */
export function FireshareActions({ path, url, gameName, defaultTitle, clip }: Props) {
  const configured = useFireshare((s) => isConfigured(s.config));
  if (url) {
    return (
      <span className="path-actions">
        <IconButton label="Copy Fireshare link" size="sm" icon={<Link size={15} />} onClick={() => void copyLink(url)} />
        <IconButton label="Open in Fireshare" size="sm" icon={<ExternalLink size={15} />} onClick={() => void openLink(url)} />
      </span>
    );
  }
  if (!configured) return null;
  return (
    <IconButton
      label="Upload to Fireshare"
      size="sm"
      icon={<CloudUpload size={15} />}
      onClick={() => requestUpload(path, gameName, defaultTitle, clip)}
    />
  );
}
