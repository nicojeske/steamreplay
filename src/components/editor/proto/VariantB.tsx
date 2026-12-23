// PROTOTYPE (#140), throwaway. B: suggestions and highlights stack in rows, so that their titles can be read with the
// whole hour in sight. Colour = highlight kind. Moments colour the waveform, markers sit on the ruler.
// A lower panel gets fewer rows; nothing scrolls.
import { Check, Repeat2 } from "lucide-react";
import { formatDuration } from "../../../lib/format";
import { outerBounds } from "../../../lib/suggestions";
import { selectHighlight, shownSegments } from "../../../state/highlights";
import { goToMoment, useView } from "../../../state/view";
import { KIND_ICON, Overview, StepButtons, Ticks, TrackFrame, Wave, boxesOf, markTitle, markerIcon, markerTitle, recTip, textW, useScale, useSize, type Scale, type VariantProps } from "./shared";

const HEAD = 124;
export const ROW = 23;
const [OVERVIEW, RULER, AUDIO_MIN, EXPORTS] = [26, 34, 46, 20];

export function VariantB({ data }: VariantProps) {
  const [laneRef, { w }] = useSize<HTMLDivElement>();
  const [rootRef, { h }] = useSize<HTMLDivElement>();
  const sc = useScale(w);
  const room = h - OVERVIEW - RULER - AUDIO_MIN - EXPORTS - 6;
  const rowCount = Math.min(5, Math.max(1, Math.floor(room / ROW)));
  const audioH = Math.max(AUDIO_MIN, h - OVERVIEW - RULER - EXPORTS - 6 - rowCount * ROW);

  const top = data.spikes.slice(0, 20);
  let lastNum = -Infinity;
  const nums = top.map((s, i) => ({ i, x: sc.x(s.startS) })).sort((a, b) => a.x - b.x).filter(({ x }) => x > -10 && x < w && x - lastNum > 24 && ((lastNum = x), true));
  let flagEnd = -Infinity;

  return (
    <div className="pt-b pt-variant" ref={rootRef}>
      <div className="pt-row" style={{ height: OVERVIEW }}>
        <div className="pt-head" style={{ width: HEAD }}><Visible /></div>
        <Overview height={OVERVIEW - 2}>
          {(ow, x) => (
            <>
              <Wave data={data} width={ow} height={OVERVIEW - 2} whole />
              {data.records.map((r) => (
                <i key={r.id} className={`pt-dash ${r.status}`} style={{ left: x(outerBounds(r).startS), width: Math.max(3, x(outerBounds(r).endS) - x(outerBounds(r).startS)), background: `var(--kind-${r.kind})` }} />
              ))}
            </>
          )}
        </Overview>
      </div>
      <TrackFrame data={data} head={HEAD} sc={sc} laneRef={laneRef}>
        <div className="pt-row pt-ruler" style={{ height: RULER }}>
          <div className="pt-head" style={{ width: HEAD }}><span className="pt-name">Markers</span><span className="pt-count">{data.markers.length}</span></div>
          <div className="pt-lane">
            <Ticks sc={sc} />
            {data.markers.map((m, i) => {
              const x = sc.x(m.videoTimeS);
              const Icon = markerIcon(m);
              const title = markerTitle(m);
              const showText = m.title !== "" && x > flagEnd;
              if (showText) flagEnd = x + Math.min(120, textW(title)) + 24;
              return x < -10 || x > w ? null : (
                <div key={i} className={`pt-pin is-${m.kind}`} data-hit={`marker|${m.videoTimeS}`} data-tip={title} style={{ left: x }}>
                  <Icon size={12} />
                  {showText && <span style={{ maxWidth: 120 }}>{title}</span>}
                </div>
              );
            })}
          </div>
        </div>
        <div className="pt-row pt-b-rows" style={{ height: rowCount * ROW + 4 }}>
          <div className="pt-head is-tall" style={{ width: HEAD }}>
            <span className="pt-name">Highlights</span>
            <span className="pt-count">{data.records.filter((r) => r.status === "kept").length} kept</span>
            <span className="pt-count">{data.records.filter((r) => r.status !== "kept").length} pending</span>
            <StepButtons what="highlight" times={data.records.map((r) => outerBounds(r).startS)} go={(i) => selectHighlight(data.records[i])} />
          </div>
          <div className="pt-lane">
            <HighlightCards data={data} sc={sc} w={w} rowCount={rowCount} />
          </div>
        </div>
        <div className="pt-row" style={{ height: audioH }}>
          <div className="pt-head is-tall" style={{ width: HEAD }}>
            <span className="pt-name">{data.finding ? "Loud moments" : "Moments"}</span>
            <span className="pt-count">{data.spikes.length}</span>
            <StepButtons what="moment" times={data.spikes.map((s) => s.startS)} go={(i) => goToMoment(i, data.spikes[i].startS)} />
          </div>
          <div className="pt-lane">
            <Wave data={data} width={w} height={audioH - 1} tint={data.finding && sc.end - sc.start > 600 ? top : data.spikes} />
            {data.spikes.map((s, i) => {
              const b = boxesOf([s], sc, 5);
              return b && (i < 20 || sc.end - sc.start <= 600) ? (
                <div key={i} className={`pt-hot ${i === data.selectedSpike ? "is-selected" : ""}`} data-hit={`spike|${i}`} data-tip={`Moment #${i + 1} · ${formatDuration(s.endS - s.startS)}`} style={{ left: b.x, width: b.end - b.x }} />
              ) : null;
            })}
            {nums.map(({ i, x }) => <span key={i} className="pt-num" data-hit={`spike|${i}`} style={{ left: Math.max(0, x) }}>#{i + 1}</span>)}
          </div>
        </div>
        <div className="pt-row pt-b-exports" style={{ height: EXPORTS }}>
          <div className="pt-head" style={{ width: HEAD }}><span className="pt-name">Exports</span><span className="pt-count">{data.exports.length}</span></div>
          <div className="pt-lane">
            {data.exports.map((m, i) => {
              const b = boxesOf(m.segments, sc);
              return b && (
                <div key={i} data-hit={`export|${i}`} data-tip={`Export: ${markTitle(m)}`}>
                  {b.boxes.map((x, j) => (
                    <div key={j} className={`pt-block ${m.kind}`} style={{ left: x.x, width: x.w }}>
                      {m.kind === "pending" && <i className="pt-fill" style={{ width: `${m.fraction * 100}%` }} />}
                      {x.w > 50 && j === 0 && <span className="pt-label"><em>{markTitle(m)}</em></span>}
                    </div>
                  ))}
                  {m.kind === "pending" && <span className="pt-beside" style={{ left: b.end + 4 }}>{Math.round(m.fraction * 100)} %</span>}
                </div>
              );
            })}
          </div>
        </div>
      </TrackFrame>
    </div>
  );
}

function Visible() {
  const span = useView((s) => s.viewEndS - s.viewStartS);
  return <span className="pt-count num">{formatDuration(span)} visible</span>;
}

export function HighlightCards({ data, sc, w, rowCount }: VariantProps & { sc: Scale; w: number; rowCount: number }) {
  // Each title takes the first row that is free at its place; without one only the block shows.
  const ends = Array.from({ length: rowCount }, () => -Infinity);
  const items = data.records.flatMap((r) => {
    const b = boxesOf(shownSegments(r), sc);
    if (!b) return [];
    const full = Math.min(190, textW(r.title) + 30);
    let label = Math.max(b.end - b.x, full);
    let row = ends.findIndex((e) => e <= b.x);
    if (row < 0) {
      row = ends.indexOf(Math.min(...ends));
      label = 0;
    }
    ends[row] = Math.max(ends[row], b.x + Math.max(label, b.end - b.x) + 6);
    return [{ r, b, row, label }];
  });
  const gag = data.gagShown;
  const members = items.filter((x) => gag?.members.includes(x.r.id));
  return (
    <>
            {members.length > 1 && (
              <svg className="pt-gagline" width={w} height={rowCount * ROW + 4}>
                <polyline points={members.map(({ b, row }) => `${b.x + 3},${row * ROW + 2 + ROW / 2}`).join(" ")} />
              </svg>
            )}
            {items.map(({ r, b, row, label }) => {
              const Icon = KIND_ICON[r.kind];
              const g = data.gags.find((x) => x.members.includes(r.id));
              return (
                <div
                  key={r.id}
                  className={`pt-card ${r.status} ${r.id === data.selectedId ? "is-selected" : ""} ${gag?.members.includes(r.id) ? "in-gag" : ""}`}
                  data-hit={`rec|${r.id}|`}
                  data-tip={recTip(r, g)}
                  style={{ left: b.x, top: row * ROW + 2, width: Math.max(label, b.end - b.x), height: ROW - 3, "--c": `var(--kind-${r.kind})`, "--cf": `var(--fill-${r.kind}, var(--kind-${r.kind}))` } as React.CSSProperties}
                >
                  {b.boxes.map((x, j) => <i key={j} className="pt-extent" data-hit={`rec|${r.id}|${j}`} style={{ left: x.x - b.x, width: x.w }} />)}
                  {label > 0 && <span className="pt-label">{r.status === "kept" ? <Check size={12} /> : <Icon size={12} />} {g && <Repeat2 size={11} />} <em>{r.title}</em></span>}
                </div>
              );
            })}
    </>
  );
}
