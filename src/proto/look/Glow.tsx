// PROTOTYPE (#142), throwaway. The ground behind the panels takes its colour from the open recording's picture.
// All made-up recordings share one video, so each game's hue is turned here to show different colours.
import { useEffect, useState } from "react";
import { thumbnailUrl } from "../../lib/replay";
import { useUi } from "../../state/ui";
import { useLook } from "./state";

const turn = (id: string) => ([...(id.match(/_(\d+)_/)?.[1] ?? id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7) * 47) % 360;

const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** What the ground shows: the picture, more colourful, laid over the grey, and never brighter than second-line text can stand (4.5). */
const [GROUND, SHARE, MAX_Y] = [42, 0.42, 0.055];
function cap(d: Uint8ClampedArray) {
  for (let i = 0; i < d.length; i += 4) {
    const grey = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    let px = [0, 1, 2].map((k) => GROUND * (1 - SHARE) + SHARE * Math.min(255, Math.max(0, grey + 1.5 * (d[i + k] - grey))));
    while (0.2126 * linear(px[0]) + 0.7152 * linear(px[1]) + 0.0722 * linear(px[2]) > MAX_Y) px = px.map((v) => v * 0.97);
    [d[i], d[i + 1], d[i + 2]] = px;
  }
}

export function Glow() {
  const glow = useLook((s) => s.glow);
  const id = useUi((s) => s.lastSessionId);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let gone = false;
    fetch(thumbnailUrl(id)).then((r) => r.blob()).then(createImageBitmap).then((img) => {
      const c = document.createElement("canvas");
      [c.width, c.height] = [16, 9];
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0, 16, 9);
      // The hue most of the picture's colour has; lightness and strength are fixed, so text on it stays readable.
      const picture = g.getImageData(0, 0, 16, 9);
      const d = picture.data;
      let [x, y] = [0, 0];
      for (let i = 0; i < d.length; i += 4) {
        const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
        x += r - (gr + b) / 2;
        y += (Math.sqrt(3) / 2) * (gr - b);
      }
      const hue = (Math.atan2(y, x) * 180) / Math.PI + turn(id);
      if (gone) return;
      document.documentElement.style.setProperty("--glow", `oklch(0.36 0.115 ${(hue + 390) % 360})`);
      cap(picture.data);
      g.putImageData(picture, 0, 0);
      setSrc(c.toDataURL());
    }).catch(() => !gone && setSrc(null));
    return () => { gone = true; };
  }, [id]);
  if (!id || glow === "off" || !src) return null;
  return <div className={`lk-glow is-${glow}`} aria-hidden>{glow !== "colour" && <i style={{ backgroundImage: `url(${src})`, filter: `blur(60px) hue-rotate(${turn(id)}deg)` }} />}</div>;
}
