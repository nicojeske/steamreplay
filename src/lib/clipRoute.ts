// How the file of a clip reaches the clip editor's video element, and what is learnt about that while the app runs.

import type { CopyReason, PreviewMode } from "../bindings";

/** `proxy`: the H.264 copy instead of the file. `blob`: fetched into a blob first. */
export type Route = { proxy: boolean; blob: boolean };

/** `warn`: the file itself plays, although it shows wrongly here. */
export type FirstRoute = Route & { warn: boolean };

/**
 * `customScheme`: files are always fetched into a blob first. Always so on Linux: the AppImage's WebKit cannot
 * load `replay://` into a video element, and elsewhere the video often hung for good after a jump past the
 * loaded part (#121, F2). On Windows it is learnt when a URL fails.
 *
 * This PC's clips all come from Steam recordings, so what one needed counts for all of them. A downloaded
 * file can be anything somebody uploaded: what it needed counts for it alone.
 */
export function createRoutes(customScheme: boolean) {
  const own: Route = { proxy: false, blob: false };
  const downloads = new Map<string, Route>();
  const learnt = (file: string, downloaded: boolean): Route => (downloaded ? (downloads.get(file) ?? { proxy: false, blob: false }) : own);
  return {
    /** The route to try first, by the playback setting; `need`: why this file shows wrongly without an error. */
    first(file: string, downloaded: boolean, mode: PreviewMode, need: CopyReason | null): FirstRoute {
      const known = learnt(file, downloaded);
      const proxy = mode === "transcode" || (mode === "auto" && (known.proxy || need !== null));
      return { proxy, blob: customScheme || known.blob, warn: mode === "original" && need === "format" };
    },
    learn(file: string, downloaded: boolean, what: Partial<Route>) {
      const next = { ...learnt(file, downloaded), ...what };
      if (downloaded) downloads.set(file, next);
      else Object.assign(own, next);
    },
  };
}
