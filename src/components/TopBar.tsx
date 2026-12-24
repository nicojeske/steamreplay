import { Keyboard, Settings } from "lucide-react";
import type { SessionSummary } from "../bindings";
import { formatDuration, formatRelativeDate } from "../lib/format";
import { useWindowState } from "../state/window";
import { IconButton } from "./ui/Button";
import { WindowButtons } from "./WindowButtons";

type Props = {
  /** The recording on screen; `null` also while a clip is. */
  session: SessionSummary | null;
  onSettings: () => void;
  onShortcuts: () => void;
};

/**
 * The app's name, the open recording, and the buttons that count for the whole app. It is the window's
 * title bar too: everything in it that isn't a button moves the window, a double-click maximises it.
 */
export function TopBar({ session, onSettings, onShortcuts }: Props) {
  const { focused, maximized, decorated } = useWindowState();
  return (
    <header className={`topbar ${focused ? "" : "is-unfocused"}`} data-tauri-drag-region="deep">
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
      {!decorated && <WindowButtons maximized={maximized} />}
    </header>
  );
}
