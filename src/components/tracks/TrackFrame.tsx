import { useEffect, useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { wheelIntent, type WheelIntent } from "../../lib/laneGeometry";

export const HEAD_W = 150;
/** The ruler's height, px. */
export const RULER_H = 24;

type Props = Omit<HTMLAttributes<HTMLDivElement>, "onWheel"> & {
  /** Width of the headers, px. */
  headWidth?: number;
  /** The ruler's header, and the ruler. They stay in place while the tracks scroll. */
  corner?: ReactNode;
  ruler: ReactNode;
  /** `Track`s. */
  children: ReactNode;
  /** Lies over the ruler and every track, placed in px from the lanes' left edge: selection, playhead. The pointer goes through it. */
  over?: ReactNode;
  /** A `TrackStrip`, which stays in place below the tracks. */
  strip?: ReactNode;
  /** The lanes' width in px, which `onWidth` told; 0 before that. */
  width: number;
  onWidth: (width: number) => void;
  /** Tells the room for the tracks between ruler and strip, px: for a track that takes more the more there is. */
  onRoom?: (height: number) => void;
  /** The wheel over the lanes, `x` px from their left edge. Over the headers it scrolls the tracks. */
  onWheel: (intent: WheelIntent, x: number) => void;
};

/**
 * Named tracks below one ruler: those of the recording's timeline or of the clip editor. Tracks that
 * don't fit scroll between the ruler and the strip. It knows no time: the owner places everything by
 * `width` and its own view. Other props, such as pointer handlers, go to the element around ruler and
 * tracks; a header's left edge is that element's.
 */
export function TrackFrame({ headWidth = HEAD_W, corner, ruler, children, over, strip, width, onWidth, onRoom, onWheel, className = "", ...rest }: Props) {
  const mainRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ headWidth, width, onWidth, onRoom, onWheel });
  useEffect(() => {
    latest.current = { headWidth, width, onWidth, onRoom, onWheel };
  });

  useLayoutEffect(() => {
    const [lane, scroll] = [laneRef.current, scrollRef.current];
    if (!lane || !scroll) return;
    const measure = () => {
      latest.current.onWidth(Math.floor(lane.getBoundingClientRect().width));
      latest.current.onRoom?.(scroll.clientHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(lane);
    ro.observe(scroll);
    return () => ro.disconnect();
  }, []);

  // A native listener, as it must not be passive.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const listener = (e: WheelEvent) => {
      const { headWidth, width, onWheel } = latest.current;
      const x = e.clientX - el.getBoundingClientRect().left - headWidth;
      if (x < 0 || x >= width) return;
      e.preventDefault();
      onWheel(wheelIntent(e), x);
    };
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, []);

  return (
    <div className="tracks" style={{ "--track-head": `${headWidth}px`, "--track-lane": `${width}px` } as CSSProperties}>
      <div {...rest} ref={mainRef} className={`tracks-main ${className}`}>
        <div className="track-ruler" style={{ height: RULER_H }}>
          <div className="track-head">{corner}</div>
          <div className="track-lane">{ruler}</div>
        </div>
        <div className="tracks-scroll" ref={scrollRef}>
          <div className="tracks-measure" ref={laneRef} />
          {children}
        </div>
        <div className="tracks-over">{over}</div>
      </div>
      {strip}
    </div>
  );
}
