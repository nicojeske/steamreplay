import { Keyboard, Settings } from "lucide-react";
import type { SessionSummary } from "../bindings";
import { formatDuration, formatRelativeDate } from "../lib/format";
import { IconButton } from "./ui/Button";

type Props = {
  /** The recording on screen; `null` also while a clip is. */
  session: SessionSummary | null;
  onSettings: () => void;
  onShortcuts: () => void;
};

/** The app's name, the open recording, and the buttons that count for the whole app. */
export function TopBar({ session, onSettings, onShortcuts }: Props) {
  return (
    <header className="topbar">
      <span className="brand">
        <img src="/icon.svg" alt="" width={20} height={20} />
        SteamReplay
      </span>
      {session && (
        <span className="topbar-open">
          <strong className="truncate">{session.gameName}</strong>
          <span>{formatRelativeDate(session.startedAt)}</span>
          <span className="num">{formatDuration(session.durationS)}</span>
        </span>
      )}
      <span className="spacer" />
      <IconButton label="Keyboard shortcuts" shortcut="shortcuts" tooltipSide="bottom" icon={<Keyboard size={17} />} onClick={onShortcuts} />
      <IconButton label="Settings" shortcut="settings" tooltipSide="bottom" icon={<Settings size={17} />} onClick={onSettings} />
    </header>
  );
}
