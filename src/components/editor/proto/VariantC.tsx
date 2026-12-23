// PROTOTYPE (#140), throwaway. C: tracks by status: To review, Highlights (kept), one per running gag, Exports; the
// selection has a track of its own. Colour = track. Neighbours too close to read become one block with a count that
// zooms in. Moments are a heat strip. A chevron folds a track to a thin line; what still doesn't fit scrolls.
import { useState } from "react";
import { ChevronDown, ChevronRight, Repeat2 } from "lucide-react";
import type { HighlightRecord } from "../../../bindings";
import { joinedLength } from "../../../lib/cuts";
import { formatDuration } from "../../../lib/format";
import { outerBounds } from "../../../lib/suggestions";
import { useSelectionSegments } from "../../../state/cutting";
import { selectGag, selectHighlight, shownSegments } from "../../../state/highlights";
import { KIND_ICON, Overview, StepButtons, Ticks, TrackFrame, Wave, boxesOf, markTitle, markerIcon, markerTitle, recTip, useScale, useSize, type Scale, type VariantProps } from "./shared";

const HEAD = 150;

type Entry = { key: string; startS: number; endS: number; segments: readonly { startS: number; endS: number }[]; title: string; hit: string; tip: string; selected: boolean; icon?: React.ReactNode; progress?: number };

/** Entries closer than 30 px that are too narrow for a title become one group. */
function cluster(entries: Entry[], sc: Scale): Entry[][] {
  const out: Entry[][] = [];
  for (const e of [...entries].sort((a, b) => a.startS - b.startS)) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    const small = (x: Entry) => (x.endS - x.startS) * sc.pxPerS < 40;
    if (prev && small(e) && small(prev) && sc.x(e.startS) - sc.x(prev.endS) < 30) last.push(e);
    else out.push([e]);
  }
  return out;
}

function Blocks({ entries, sc }: { entries: Entry[]; sc: Scale }) {
  const groups = cluster(entries, sc);
  return (
    <>
      {groups.map((g, i) => {
        const from = g[0].startS;
        const to = Math.max(...g.map((e) => e.endS));
        const b = boxesOf(g.length > 1 ? [{ startS: from, endS: to }] : g[0].segments, sc, 6);
        if (!b) return null;
        const next = groups[i + 1] ? sc.x(groups[i + 1][0].startS) : sc.width + 200;
        const e = g[0];
        if (g.length > 1) {
          const width = Math.max(24, b.end - b.x);
          return (
            <div key={e.key} className={`pt-block is-group ${g.some((x) => x.selected) ? "is-selected" : ""}`} data-hit={`zoom|${from}|${to}`} data-tip={g.map((x) => x.title).join("\n")} style={{ left: b.x, width }}>
              {g.length}
            </div>
          );
        }
        const room = next - b.end - 8;
        const inside = b.boxes[0].w > 46;
        return (
          <div key={e.key} data-tip={e.tip} className={`pt-item ${e.selected ? "is-selected" : ""}`}>
            {b.boxes.length > 1 && <div className="pt-link" style={{ left: b.x, width: b.end - b.x }} />}
            {b.boxes.map((x, j) => (
              <div key={j} className="pt-block" data-hit={`${e.hit}|${j}`} style={{ left: x.x, width: x.w }}>
                {e.progress !== undefined && <i className="pt-fill" style={{ width: `${e.progress * 100}%` }} />}
                {inside && j === 0 && <span className="pt-label">{e.icon} <em>{e.title}</em></span>}
              </div>
            ))}
            {!inside && room > 34 && <span className="pt-beside" data-hit={`${e.hit}|`} style={{ left: b.end + 4, maxWidth: room }}><em>{e.title}</em></span>}
          </div>
        );
      })}
    </>
  );
}

export function VariantC({ data }: VariantProps) {
  const [laneRef, { w }] = useSize<HTMLDivElement>();
  const sc = useScale(w);
  const [folded, setFolded] = useState<string[]>([]);
  const segments = useSelectionSegments();

  const row = (key: string, name: React.ReactNode, count: number | null, height: number, lane: React.ReactNode, steps?: React.ReactNode) => {
    const thin = folded.includes(key);
    return (
      <div key={key} className={`pt-row pt-c-${key.split(":")[0]} ${thin ? "is-thin" : ""}`} style={{ height: thin ? 16 : height }}>
        <div className="pt-head" style={{ width: HEAD }}>
          <button className="pt-eye" aria-label="Fold" onClick={() => setFolded((f) => (thin ? f.filter((x) => x !== key) : [...f, key]))}>
            {thin ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </button>
          <span className="pt-name">{name}</span>
          <span className="spacer" />
          {!thin && steps}
          {count !== null && <span className="pt-count is-pill">{count}</span>}
        </div>
        <div className="pt-lane">{lane}</div>
      </div>
    );
  };
  const entry = (r: HighlightRecord): Entry => {
    const Icon = KIND_ICON[r.kind];
    return { key: r.id, ...outerBounds({ segments: shownSegments(r) }), segments: shownSegments(r), title: r.title, hit: `rec|${r.id}`, tip: recTip(r, data.gags.find((g) => g.members.includes(r.id))), selected: r.id === data.selectedId, icon: <Icon size={12} /> };
  };
  const pending = data.records.filter((r) => r.status !== "kept");
  const kept = data.records.filter((r) => r.status === "kept");
  const steps = (what: string, list: HighlightRecord[]) => <StepButtons what={what} times={list.map((r) => outerBounds(r).startS)} go={(i) => selectHighlight(list[i])} />;
  const from = segments?.length ? segments[0].startS : 0;

  return (
    <div className="pt-c pt-variant">
      <div className="pt-row" style={{ height: 24 }}>
        <div className="pt-head" style={{ width: HEAD }}><span className="pt-name">{data.finding ? "Loud moments" : "Moments"}</span><span className="spacer" /><span className="pt-count is-pill">{data.spikes.length}</span></div>
        <Overview height={22}>{(_, x) => data.spikes.map((s, i) => <i key={i} className="pt-heat" style={{ left: x(s.startS) - 5, width: x(s.endS) - x(s.startS) + 10, opacity: Math.min(0.85, s.score / 16) }} />)}</Overview>
      </div>
      <TrackFrame data={data} head={HEAD} sc={sc} laneRef={laneRef} edges="none">
        <div className="pt-row pt-ruler">
          <div className="pt-head" style={{ width: HEAD }} />
          <div className="pt-lane"><Ticks sc={sc} /></div>
        </div>
        <div className="pt-row pt-c-sel" style={{ height: 20 }}>
          <div className="pt-head" style={{ width: HEAD }}><span className="pt-name">Selection</span><span className="spacer" />{segments && <span className="pt-count num">{formatDuration(joinedLength(segments))}</span>}</div>
          <div className="pt-lane">
            {!segments?.length && <span className="pt-hint">Shift+drag to select</span>}
            {!!segments?.length && (
              <>
                <div className="pt-link" style={{ left: sc.x(from), width: sc.x(segments[segments.length - 1].endS) - sc.x(from) }} />
                {segments.map((s, i) => <div key={i} className="pt-block" style={{ left: sc.x(s.startS), width: Math.max(2, (s.endS - s.startS) * sc.pxPerS) }} />)}
                <b className="pt-grip" data-edge="in" style={{ left: sc.x(from) - 8 }} />
                <b className="pt-grip" data-edge="out" style={{ left: sc.x(segments[segments.length - 1].endS) }} />
              </>
            )}
          </div>
        </div>
        {row("review", "To review", pending.length, 30, <Blocks entries={pending.map(entry)} sc={sc} />, steps("suggestion", pending))}
        {row("kept", "Highlights", kept.length, 30, <Blocks entries={kept.map(entry)} sc={sc} />, steps("highlight", kept))}
        {data.gags.map((g) => {
          const members = data.records.filter((r) => g.members.includes(r.id));
          const xs = members.map((r) => sc.x(outerBounds({ segments: shownSegments(r) }).startS));
          return row(`gag:${g.id}`, <button className="pt-gagname" title={g.title} onClick={() => selectGag(g)}><Repeat2 size={12} /> <em>{g.title}</em></button>, members.length, 20,
            <>
              <div className="pt-link" style={{ left: xs[0], width: xs[xs.length - 1] - xs[0] }} />
              {members.map((r, i) => <div key={r.id} className={`pt-node ${r.status} ${r.id === data.selectedId ? "is-selected" : ""}`} data-hit={`rec|${r.id}|`} data-tip={recTip(r, g)} style={{ left: xs[i] }}>{i + 1}</div>)}
            </>);
        })}
        {row("exports", "Exports", data.exports.length, 24, <Blocks sc={sc} entries={data.exports.map((m, i) => ({ key: `${i}`, startS: m.startS, endS: m.endS, segments: m.segments, title: m.kind === "pending" ? `${Math.round(m.fraction * 100)} % ${markTitle(m)}` : markTitle(m), hit: `export|${i}`, tip: `Export: ${markTitle(m)}`, selected: false, progress: m.kind === "pending" ? m.fraction : undefined }))} />)}
        {row("audio", "Audio", null, 50,
          <>
            <Wave data={data} width={w} height={49} />
            {data.spikes.map((s, i) => {
              const b = boxesOf([s], sc, 3);
              return b && <i key={i} className={`pt-heat ${i === data.selectedSpike ? "is-selected" : ""}`} data-hit={`spike|${i}`} data-tip={`Moment #${i + 1}`} style={{ left: b.x, width: b.end - b.x, opacity: Math.min(0.6, s.score / 24) }} />;
            })}
            {data.markers.map((m, i) => {
              const Icon = markerIcon(m);
              const x = sc.x(m.videoTimeS);
              return x > -10 && x < w ? <div key={i} className={`pt-pin is-${m.kind}`} data-hit={`marker|${m.videoTimeS}`} data-tip={markerTitle(m)} style={{ left: x }}><Icon size={12} /></div> : null;
            })}
          </>)}
      </TrackFrame>
    </div>
  );
}
