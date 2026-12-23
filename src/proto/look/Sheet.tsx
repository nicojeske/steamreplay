// PROTOTYPE (#142), throwaway. Every shared control in every state, and the colours with their contrast.
// `sim-hover` and `sim-focus` show a state without the pointer or the focus being there.
import { useLayoutEffect, useState, type ReactNode } from "react";
import { BookOpen, Check, ChevronDown, CircleAlert, CircleDot, Flag, Flame, Laugh, Library, Search, Skull, Sparkles, Upload } from "lucide-react";
import { Button, IconButton } from "../../components/ui/Button";
import { Badge, Callout, Kbd, ProgressBar } from "../../components/ui/misc";
import { Segmented } from "../../components/ui/Segmented";
import { Slider } from "../../components/ui/Slider";
import { useLook } from "./state";
import { useLight } from "../light/state";

const STATES = ["", "sim-hover", "sim-focus", "on", "off"] as const;
const Row = ({ name, children }: { name: string; children: ReactNode }) => (<><div className="lk-name">{name}</div>{children}</>);
const five = (f: (state: string, disabled: boolean, on: boolean) => ReactNode) => STATES.map((s) => <div key={s}>{f(s.startsWith("sim") ? s : "", s === "off", s === "on")}</div>);

export function Sheet() {
  const [v, setV] = useState(60);
  const [seg, setSeg] = useState("all");
  return (
    <div className="lk-sheet">
      <div className="lk-cols">
        <section className="pl-panel">
          <header className="pl-head"><div className="pl-tabs"><button className="pl-tab is-on">Controls</button><button className="pl-tab">Another tab <span className="pl-count">3</span></button><button className="pl-tab sim-hover">Under the pointer</button></div></header>
          <div className="lk-grid">
            <div /><b>Normal</b><b>Hover</b><b>Focus</b><b>Selected</b><b>Disabled</b>
            <Row name="Main button">{five((c, d, on) => !on && <Button variant="primary" className={c} disabled={d} icon={<Upload size={14} />}>Export <Kbd>Ctrl+E</Kbd></Button>)}</Row>
            <Row name="Button">{five((c, d, on) => !on && <Button className={c} disabled={d}>Export clip</Button>)}</Row>
            <Row name="Small button">{five((c, d, on) => !on && <Button size="sm" className={c} disabled={d}>Approve <Kbd>A</Kbd></Button>)}</Row>
            <Row name="Quiet button">{five((c, d, on) => !on && <Button size="sm" variant="ghost" className={c} disabled={d}>Take out</Button>)}</Row>
            <Row name="Danger">{five((c, d, on) => !on && <Button size="sm" variant="danger" className={c} disabled={d}>Delete</Button>)}</Row>
            <Row name="Icon button">{five((c, d, on) => <IconButton label="Library" icon={<Library size={16} />} className={c} disabled={d} active={on} />)}</Row>
            <Row name="Field">{five((c, d, on) => !on && <input className={`input ${c}`} disabled={d} defaultValue="Goblin hat" />)}</Row>
            <Row name="Empty field">{five((c, d, on) => !on && <input className={`input ${c}`} disabled={d} placeholder="Clip name" />)}</Row>
            <Row name="Search">{five((c, _d, on) => !on && _d === false && <div className={`search ${c}`}><Search size={14} /><input placeholder="Search games" /></div>)}</Row>
            <Row name="Select">{five((c, d, on) => !on && <select className={`select ${c}`} disabled={d}><option>Original quality</option></select>)}</Row>
            <Row name="Check box">{five((c, d, on) => <label className="highlights-filter"><input type="checkbox" className={c} disabled={d} defaultChecked={on} />Ignored</label>)}</Row>
            <Row name="Slider">{five((c, d, on) => !on && c !== "sim-hover" && <div className={c === "sim-focus" ? "lk-focus-thumb" : ""}><Slider label="x" value={v} min={0} max={100} onChange={setV} disabled={d} /></div>)}</Row>
            <Row name="Choice"><div className="lk-wide"><Segmented label="x" size="sm" value={seg} onChange={setSeg} options={[{ value: "all", label: "All" }, { value: "rec", label: "Recordings" }, { value: "clips", label: "Clips" }]} /></div><div /></Row>
            <Row name="Chips"><div className="lk-wide lk-line"><Badge tone="clip">Clip</Badge><Badge>AV1</Badge><span className="review-chip review-awaiting">Awaiting review</span><span className="review-chip review-reviewed">Reviewed</span><span className="review-chip review-failed">Failed</span><button className="tag-chip" style={{ "--tag": "#0088ff" } as React.CSSProperties}>Ben</button><button className="tag-chip is-on" style={{ "--tag": "#ff5500" } as React.CSSProperties}><Check size={12} /> Ana</button></div></Row>
            <Row name="Progress"><div className="lk-wide"><ProgressBar value={0.6} /></div><div /></Row>
          </div>
          <div className="lk-pad"><Callout>The folder is on another drive, so the export copies the file.</Callout><Callout tone="warn">This selection is longer than 10 minutes.</Callout><Callout tone="danger">Fireshare is not reachable.</Callout></div>
        </section>
        <section className="pl-panel">
          <header className="pl-head"><span className="pl-title">Colours</span></header>
          <Colours />
        </section>
      </div>
    </div>
  );
}

const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
export function rgb(colour: string): [number, number, number] {
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = colour;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}
const lum = (c: string) => rgb(c).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const hex = (c: string) => `#${rgb(c).map((v) => v.toString(16).padStart(2, "0")).join("")}`;

const TEXTS = [["--text", "Text"], ["--muted", "Second line"], ["--faint", "Faint"], ["--accent", "Accent"], ["--danger", "Failed"], ["--warn", "Warning"], ["--success", "Done"]] as const;
const GROUNDS = [["--bg", "Ground"], ["--surface-1", "Panel"], ["--surface-2", "Raised"], ["--surface-hover", "Hover"], ["--row-on", "Selected"]] as const;
const MEANING = [
  ["--kind-funny", "Funny", Laugh], ["--kind-hype", "Hype", Flame], ["--kind-fail", "Fail", Skull], ["--kind-story", "Story", BookOpen], ["--kind-other", "Other", CircleDot],
  ["--spike", "Moment", Laugh], ["--selection", "Selection", ChevronDown], ["--playhead", "Playhead", ChevronDown], ["--accent", "Selected, focus", Sparkles], ["--marker", "Marker", Flag], ["--export-mark", "Export", Upload], ["--danger", "Failed", CircleAlert],
] as const;

function Colours() {
  const look = useLook();
  const light = useLight();
  const [css, setCss] = useState<Record<string, string>>({});
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useLayoutEffect(() => {
    const cs = getComputedStyle(document.documentElement);
    setCss(Object.fromEntries([...TEXTS, ...GROUNDS, ...MEANING].map(([n]) => [n, cs.getPropertyValue(n).trim() || "#000"])));
  }, [look, light]);
  if (!css["--text"]) return null;
  return (
    <div className="lk-pad">
      <p className="muted">Contrast of text on each ground. 4.5 is the usual lower limit for small text.</p>
      <table className="lk-table">
        <thead><tr><th />{GROUNDS.map(([n, t]) => <th key={n} style={{ background: css[n] }}>{t}<br /><small>{hex(css[n])}</small></th>)}</tr></thead>
        <tbody>{TEXTS.map(([n, t]) => <tr key={n}><td>{t} <small className="faint">{hex(css[n])}</small></td>{GROUNDS.map(([g]) => { const r = contrast(css[n], css[g]); return <td key={g} style={{ background: css[g], color: css[n] }}>{r.toFixed(1)}{r < 4.5 && " ✕"}</td>; })}</tr>)}</tbody>
      </table>
      <p className="muted">What each colour means.</p>
      <div className="lk-meaning">{MEANING.map(([n, t, Icon]) => <div key={n + t}><i style={{ background: css[n] }} /><Icon size={14} style={{ color: css[n] }} /><span>{t}</span><small className="faint">{hex(css[n])}</small></div>)}</div>
    </div>
  );
}
