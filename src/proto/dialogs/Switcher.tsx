// PROTOTYPE (#150), throwaway. The yellow bar: flips the sets, switches each piece alone, and opens everything there is to look at.
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { openShortcuts } from "../../state/shortcutsOverlay";
import { openClipEditor, useClipEditor } from "../../state/clipEditor";
import { openApproveFor, selectHighlight, useHighlights } from "../../state/highlights";
import { toast } from "../../state/toasts";
import type { Update } from "../../lib/updater";
import { useReviewQueue } from "../Jobs";
import { setLayoutState } from "../state";
import "../look/state";
import "@fontsource-variable/ibm-plex-sans";
import "../look/look.css";
import "../clip/clip.css";
import "../small/small.css";
import "./dialogs.css";
import "../light/light.css";
import { LIGHTS, SWITCHES, cycleLight, stepLight, useLight } from "../light/state";
import { useLook } from "../look/state";
import { Sheet } from "../look/Sheet";
import { openFakeUpload } from "./fakeUpload";

export function DialogSwitcher({ onSettings, onUpdate }: { onSettings: () => void; onUpdate: (u: Update) => void }) {
  const clip = useClipEditor((s) => s.entry);
  const { awaiting } = useReviewQueue();
  const [small, setSmall] = useState(false);
  const light = useLight();
  const sheet = useLook((s) => s.sheet);
  if (!import.meta.env.DEV) return null;
  if (small) return <div className="pl-switcher sm-switcher dg-switcher" onMouseDown={(e) => e.preventDefault()}><div><button onClick={() => setSmall(false)}>{light.light} · show the bar</button></div></div>;
  const approve = () => {
    const { state } = useHighlights.getState();
    const r = state.kind === "ready" ? state.listing.records.find((x) => x.status === "suggested") : undefined;
    if (!r) return;
    setLayoutState({ bRight: true, bTop: "highlights" });
    selectHighlight(r);
    window.setTimeout(() => openApproveFor(r), 150);
  };
  const leave = async () => {
    if (!clip) { if (!awaiting[0]) return; await openClipEditor(awaiting[0]); await new Promise((r) => setTimeout(r, 700)); }
    useClipEditor.setState({ asking: true });
  };
  const show: [string, () => void][] = [
    ["Settings", onSettings],
    ["Upload", () => openFakeUpload()],
    ["Approve", approve],
    ["Shortcuts", openShortcuts],
    ["Leave a clip", () => void leave()],
    ["Error", () => toast.error("Boss dies to a chicken could not be uploaded: Fireshare answered 502 Bad Gateway. It is kept here and can be uploaded again.", [{ label: "Retry", run: () => {} }])],
    ["Undo", () => toast.success("Ignored: Falls into the well", [{ label: "Undo", run: () => {} }])],
    ["Info", () => toast.info("Link copied")],
    ["Update", () => onUpdate({ version: "0.12.0" } as Update)],
  ];
  return (
    <>
    {sheet && <Sheet />}
    <div className="pl-switcher sm-switcher dg-switcher" onMouseDown={(e) => e.preventDefault()}>
      <div>
        <button aria-label="Previous way" onClick={() => stepLight(-1)}><ChevronLeft size={16} /></button>
        <span><b>{light.light === "dark" ? "–" : light.light}</b> {LIGHTS.find((l) => l.key === light.light)!.name}</span>
        <button aria-label="Next way" onClick={() => stepLight(1)}><ChevronRight size={16} /></button>
        {light.light !== "dark" && ([["glow", "Glow"], ["kept", "Kept blocks"], ["head", "Playhead"], ["veil", "Behind dialogs"]] as const).map(([k, name]) => (
          <button key={k} className="pl-switch-opt" data-switch={k} title="Click for the next way" onClick={() => cycleLight(k)}>{name}: {(SWITCHES[k] as Record<string, string>)[light[k]]}</button>
        ))}
        <button className="pl-switch-opt" data-show="Sheet" onClick={() => useLook.setState({ sheet: !sheet })}>{sheet ? "Back to the app" : "All controls"}</button>
      </div>
      <div>
        <b>Show</b>
        {show.map(([name, run]) => <button key={name} data-show={name} onClick={run}>{name}</button>)}
        <button className="pl-switch-opt" onClick={() => setSmall(true)}>Hide this bar</button>
        <b>Window</b>
        {([[1440, 900], [1100, 680], [960, 600]] as const).map(([w, h]) => <button key={w} onClick={() => void getCurrentWindow().setSize(new LogicalSize(w, h))}>{w}×{h}</button>)}
      </div>
    </div>
    </>
  );
}
