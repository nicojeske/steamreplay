import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useShortcut, type ShortcutId } from "../../lib/shortcuts";
import { useUi } from "../../state/ui";
import { IconButton } from "./Button";
import { Slider } from "./Slider";

const toggleMute = () => {
  const { muted, volume, set } = useUi.getState();
  // Unmuting at volume 0 would stay silent; come back at a usable level instead.
  set(muted || volume === 0 ? { muted: false, volume: volume === 0 ? 0.5 : volume } : { muted: true });
};

/** Mute button and volume slider of a transport, owning its mute key. Saved on this machine (`state/ui.ts`). */
export function Volume({ shortcut }: { shortcut: Extract<ShortcutId, "mute" | "clipMute"> }) {
  const volume = useUi((s) => s.volume);
  const muted = useUi((s) => s.muted);
  useShortcut(shortcut, toggleMute);
  const silent = muted || volume === 0;
  const icon = silent ? <VolumeX size={17} /> : volume < 0.5 ? <Volume1 size={17} /> : <Volume2 size={17} />;
  const setVolume = (v: number) => useUi.getState().set({ volume: Math.min(1, Math.max(0, v)), muted: false });
  return (
    <div className="volume">
      <IconButton label={silent ? "Unmute" : "Mute"} shortcut={shortcut} icon={icon} onClick={toggleMute} />
      <div
        className="volume-slider"
        onWheel={(e) => {
          if (e.deltaY !== 0) setVolume(useUi.getState().volume + (e.deltaY < 0 ? 0.05 : -0.05));
        }}
      >
        <Slider label="Volume" value={silent ? 0 : Math.round(volume * 100)} min={0} max={100} onChange={(v) => setVolume(v / 100)} />
      </div>
    </div>
  );
}
