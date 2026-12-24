// The open recording's picture as a glow on the ground behind the panels. To go back to solid panels on
// a plain ground, take the call of `useGlow` out of App.tsx: everything see-through hangs on `data-glow`.

import { useEffect } from "react";
import { GLOW, glowPicture, SMALL } from "../lib/glow";
import { thumbnailUrl } from "../lib/replay";
import { onThemeChange } from "./ui";

/** Keeps what `paint` shows at the picture of the recording asked for last; `null` is a plain ground. */
export function createGlow(read: (id: string) => Promise<Uint8ClampedArray>, paint: (picture: Uint8ClampedArray | null) => void) {
  let wanted: string | null = null;
  let picture: Uint8ClampedArray | null = null;
  const put = (next: Uint8ClampedArray | null) => paint((picture = next));
  return {
    /** Until the new picture is there, the last one stays. */
    show(id: string | null) {
      wanted = id;
      if (id === null) return put(null);
      const arrived = (next: Uint8ClampedArray | null) => {
        if (wanted === id) put(next);
      };
      // Without a picture the ground is plain, which is no error.
      read(id).then(arrived, () => arrived(null));
    },
    /** After a change of theme. */
    repaint: () => paint(picture),
  };
}

function context({ width, height }: { width: number; height: number }) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  return canvas.getContext("2d")!;
}

async function readSmall(id: string): Promise<Uint8ClampedArray> {
  const res = await fetch(thumbnailUrl(id));
  if (!res.ok) throw new Error(`${res.status}`);
  const image = await createImageBitmap(await res.blob());
  const small = context(SMALL);
  small.imageSmoothingQuality = "high";
  small.drawImage(image, 0, 0, SMALL.width, SMALL.height);
  image.close();
  return small.getImageData(0, 0, SMALL.width, SMALL.height).data;
}

function paintGround(picture: Uint8ClampedArray | null) {
  const { dataset, style } = document.documentElement;
  if (!picture) {
    delete dataset.glow;
    style.removeProperty("--glow");
    return;
  }
  const glow = context(GLOW);
  glow.putImageData(new ImageData(glowPicture(picture, dataset.theme === "light" ? "light" : "dark"), GLOW.width, GLOW.height), 0, 0);
  style.setProperty("--glow", `url(${glow.canvas.toDataURL()})`);
  dataset.glow = "";
}

const glow = createGlow(readSmall, paintGround);

/** Shows the glow of recording `id`, or a plain ground. */
export function useGlow(id: string | null) {
  useEffect(() => onThemeChange(glow.repaint), []);
  useEffect(() => glow.show(id), [id]);
}
