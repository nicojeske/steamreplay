// PROTOTYPE (#140), throwaway. D: what was picked in the first round. A's tracks, in the order Highlights, Moments (in the
// waveform), Exports, Markers; colour = highlight kind; a selected running gag joins its members with a line.
// E (`stack`): height left over gives the highlights more rows, so that more titles can be read.
import { useState } from "react";
import { Check, Eye, EyeOff, Repeat2 } from "lucide-react";
import { formatDuration } from "../../../lib/format";
import { outerBounds } from "../../../lib/suggestions";
import { selectHighlight, shownSegments } from "../../../state/highlights";
import { goToMarker, goToMoment, useView } from "../../../state/view";
import { KIND_ICON, Overview, StepButtons, Ticks, TrackFrame, Wave, boxesOf, markTitle, markerIcon, markerTitle, recTip, textW, useScale, useSize, type VariantProps } from "./shared";
import { HighlightCards, ROW } from "./VariantB";

const HEAD = 150;
const AUDIO = 62;
type Track = "highlights" | "exports" | "moments" | "markers";

export function VariantD({ data, stack }: VariantProps & { stack: boolean }) {
  const [rootRef, { h }] = useSize<HTMLDivElement>();
  const [laneRef, { w }] = useSize<HTMLDivElement>();
  const sc = useScale(w);
  const [hidden, setHidden] = useState<Track[]>([]);
  const off = (t: Track) => hidden.includes(t);
  const bestOnly = data.spikes.length > 40 && sc.end - sc.start > 600;

  const row = (t: Track, name: string, count: number | null, height: number, steps: React.ReactNode, lane: React.ReactNode) => (
    <div className={`pt-row pt-a-${t} pt-d-${t} ${off(t) ? "is-off" : ""}`} style={{ height: off(t) ? 18 : height }}>
      <div className="pt-head" style={{ width: HEAD }}>
        <button className="pt-eye" aria-label={`${off(t) ? "Show" : "Hide"} ${name}`} onClick={() => setHidden((h) => (off(t) ? h.filter((x) => x !== t) : [...h, t]))}>
          {off(t) ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
        <i className="pt-swatch" />
        <span className="pt-name">{name}</span>
        {count !== null && <span className="pt-count">{count}</span>}
        <span className="spacer" />
        {!off(t) && steps}
      </div>
      <div className="pt-lane">{!off(t) && lane}</div>
    </div>
  );

  const top = data.spikes.slice(0, 20);
  let lastNum = -Infinity;
  const nums = (bestOnly || data.spikes.length > 40 ? top : data.spikes)
    .map((s, i) => ({ i, x: sc.x(s.startS) }))
    .sort((a, b) => a.x - b.x)
    .filter(({ x }) => x > -10 && x < w && x - lastNum > 24 && ((lastNum = x), true));
  const spare = h - 24 - AUDIO - 24 - 24 - 25;
  const rowCount = stack ? Math.min(6, Math.floor((spare - 4) / ROW)) : 1;

  // The label goes inside its block, else beside it when the next block leaves room.
  const items = data.records.flatMap((r) => {
    const b = boxesOf(shownSegments(r), sc);
    return b ? [{ r, b }] : [];
  });
  const gagBoxes = items.filter(({ r }) => data.gagShown?.members.includes(r.id));
  const marks = data.markers.map((m) => ({ m, x: sc.x(m.videoTimeS) })).filter(({ x }) => x > -10 && x < w);

  return (
    <div className="pt-a pt-d pt-variant" ref={rootRef}>
      <TrackFrame data={data} head={HEAD} sc={sc} laneRef={laneRef}>
        <div className="pt-row pt-ruler">
          <div className="pt-head" style={{ width: HEAD }}><Clock /></div>
          <div className="pt-lane"><Ticks sc={sc} /></div>
        </div>
        {row("highlights", "Highlights", data.records.length, rowCount > 1 ? rowCount * ROW + 4 : 36,
          <StepButtons what="highlight" times={data.records.map((r) => outerBounds(r).startS)} go={(i) => selectHighlight(data.records[i])} />,
          rowCount > 1 ? <HighlightCards data={data} sc={sc} w={w} rowCount={rowCount} /> : <>{gagBoxes.length > 1 && <div className="pt-gagrow" style={{ left: gagBoxes[0].b.x, width: gagBoxes[gagBoxes.length - 1].b.end - gagBoxes[0].b.x }} />}{items.map(({ r, b }, i) => {
            const Icon = KIND_ICON[r.kind];
            const gag = data.gags.find((g) => g.members.includes(r.id));
            const widest = b.boxes.reduce((m, x, j) => (x.w > b.boxes[m].w ? j : m), 0);
            const inside = b.boxes[widest].w >= 46;
            const room = (items[i + 1]?.b.x ?? w + 200) - b.end - 8;
            return (
              <div key={r.id} data-tip={recTip(r, gag)} className={`pt-item ${r.status} ${r.id === data.selectedId ? "is-selected" : ""} ${data.gagShown?.members.includes(r.id) ? "in-gag" : ""}`} style={{ "--c": `var(--kind-${r.kind})` } as React.CSSProperties}>
                {b.boxes.length > 1 && <div className="pt-link" style={{ left: b.x, width: b.end - b.x }} />}
                {b.boxes.map((x, j) => (
                  <div key={j} className="pt-block" data-hit={`rec|${r.id}|${j}`} style={{ left: x.x, width: x.w }}>
                    {inside && j === widest && (
                      <>
                        <span className="pt-label"><Icon size={12} /> <em>{r.title}</em></span>
                        <span className="pt-sub">{r.status === "kept" ? <Check size={11} /> : null}{r.status === "kept" ? "Kept" : "Pending"} · ★ {r.rank}{gag && <Repeat2 size={11} />}</span>
                      </>
                    )}
                  </div>
                ))}
                {!inside && room > 34 && (
                  <span className="pt-beside" data-hit={`rec|${r.id}|`} style={{ left: b.end + 4, maxWidth: room }}><em>{r.title}</em></span>
                )}
              </div>
            );
          })}</>)}
        {row("moments", data.finding ? "Loud moments" : "Moments", data.spikes.length, AUDIO,
          <StepButtons what="moment" times={data.spikes.map((s) => s.startS)} go={(i) => goToMoment(i, data.spikes[i].startS)} />,
          <>
            <Wave data={data} width={w} height={AUDIO - 1} tint={bestOnly ? top : data.spikes} />
            {data.spikes.map((s, i) => {
              const b = boxesOf([s], sc, 5);
              return b && !(bestOnly && i >= 20) ? (
                <div key={i} className={`pt-hot ${i === data.selectedSpike ? "is-selected" : ""}`} data-hit={`spike|${i}`} data-tip={`Moment #${i + 1} · ${formatDuration(s.endS - s.startS)}`} style={{ left: b.x, width: b.end - b.x }} />
              ) : null;
            })}
            {nums.map(({ i, x }) => <span key={i} className="pt-num" data-hit={`spike|${i}`} style={{ left: Math.max(0, x) }}>#{i + 1}</span>)}
          </>)}
        {row("exports", "Exports", data.exports.length, 24,
          <StepButtons what="export" times={data.exports.map((m) => m.startS)} go={(i) => useView.getState().seek(data.exports[i].startS)} />,
          [...data.exports.entries()].sort(([, a], [, b]) => b.endS - b.startS - (a.endS - a.startS)).map(([i, m]) => {
            const b = boxesOf(m.segments, sc);
            if (!b) return null;
            const title = m.kind === "pending" ? `${Math.round(m.fraction * 100)} % ${markTitle(m)}` : markTitle(m);
            const next = Math.min(...data.exports.map((o) => sc.x(o.startS)).filter((x) => x > b.x + 1), w + 200);
            return (
              <div key={i} data-tip={`Export: ${title}`} className={`pt-item ${m.kind}`}>
                {b.boxes.length > 1 && <div className="pt-link" style={{ left: b.x, width: b.end - b.x }} />}
                {b.boxes.map((x, j) => (
                  <div key={j} className="pt-block" data-hit={`export|${i}`} style={{ left: x.x, width: x.w }}>
                    {m.kind === "pending" && <i className="pt-fill" style={{ width: `${m.fraction * 100}%` }} />}
                    {x.w >= 46 && j === 0 && <span className="pt-label"><em>{title}</em></span>}
                  </div>
                ))}
                {b.boxes[0].w < 46 && next - b.end > 42 && <span className="pt-beside" data-hit={`export|${i}`} style={{ left: b.end + 4, maxWidth: next - b.end - 8 }}><em>{title}</em></span>}
              </div>
            );
          }))}
        {row("markers", "Markers", data.markers.length, 24,
          <StepButtons what="marker" times={data.markers.map((m) => m.videoTimeS)} go={(i) => goToMarker(data.markers[i].videoTimeS)} />,
          marks.map(({ m, x }, i) => {
            const Icon = markerIcon(m);
            const room = (marks[i + 1]?.x ?? w + 200) - x - 20;
            return (
              <div key={i} className={`pt-pin is-${m.kind}`} data-hit={`marker|${m.videoTimeS}`} data-tip={markerTitle(m)} style={{ left: x }}>
                <Icon size={13} />
                {room > 30 && <span style={{ maxWidth: Math.min(room, textW(markerTitle(m)) + 6) }}>{markerTitle(m)}</span>}
              </div>
            );
          }))}
      </TrackFrame>
      <div className="pt-row pt-a-zoom">
        <div className="pt-head" style={{ width: HEAD }}>Whole recording</div>
        <Overview height={24}>{(ow) => <Wave data={data} width={ow} height={24} whole />}</Overview>
      </div>
    </div>
  );
}

function Clock() {
  const t = useView((s) => Math.floor(s.playheadS));
  return <span className="pt-clock num">{formatDuration(t)}</span>;
}
