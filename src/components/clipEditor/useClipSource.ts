import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type CopyReason, type PreviewMode } from "../../bindings";
import { createRoutes, type FirstRoute } from "../../lib/clipRoute";
import { sentence } from "../../lib/failure";
import { errorDetails, errorMessage, Failure, IpcError, unwrap } from "../../lib/ipc";
import { REPLAY_IS_CUSTOM_SCHEME, reviewClipUrl } from "../../lib/replay";
import { clipFileGone } from "../../state/clipDownloads";
import type { Unplayable } from "./ClipStage";
import { useClipPlayback } from "./playback";

/** Kept while the app runs. */
const routes = createRoutes(REPLAY_IS_CUSTOM_SCHEME);

/** How the file reaches the video element, which file it is, and why. */
type Plan = FirstRoute & { need: CopyReason | null };

export type ClipSource =
  /** `proxy`: the H.264 copy is being made, which can take a while. */
  | { kind: "opening"; proxy: boolean; need: CopyReason | null }
  /** `startAt` and `play` carry the playback over when another route takes over. */
  | { kind: "ready"; src: string; route: Plan; startAt: number; play: boolean }
  | { kind: "failed"; message: string; details?: string };

const OPENING: ClipSource = { kind: "opening", proxy: false, need: null };

/** The file's `replay://` URL as a blob URL. The caller revokes it. */
async function blobUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Failure("Its file could not be read", `${res.status} ${await res.text()}`);
  return URL.createObjectURL(await res.blob());
}

/**
 * What the clip editor plays of the file at `clipPath`. Tries, in order: the clip's own file (usually HEVC, as Steam
 * recorded it) by URL, except on Linux; the same file fetched into a blob, on Linux or when the
 * video element cannot load the URL; and the proxy, a 720p H.264 copy (`open_review_clip_proxy`), when the webview shows no
 * picture or decodes too slowly. A `downloaded` file can be anything, so it is checked first: one the player would show
 * wrongly without an error, or too large for it, starts with the proxy. Follows the preview's playback setting: Transcode
 * always uses the proxy, Original never does, and `route.warn` says if that shows wrongly. Without a file, `null`, it
 * stays "opening"; one that is gone is told to `clipFileGone`.
 */
export function useClipSource(clipPath: string | null, downloaded: boolean) {
  const [source, setState] = useState<ClipSource>(OPENING);
  /** The source as last set, for callbacks that run after an await. */
  const current = useRef<ClipSource>(OPENING);
  const setSource = useCallback((s: ClipSource) => {
    const old = current.current;
    if (old.kind === "ready" && old.route.blob) URL.revokeObjectURL(old.src);
    current.current = s;
    setState(s);
  }, []);
  const mode = useRef<PreviewMode>("auto");
  /** Counts opens: a late answer for an earlier one is dropped. */
  const attempt = useRef(0);

  const open = useCallback(
    async (path: string, route: Plan, startAt: number, play: boolean) => {
      const mine = ++attempt.current;
      const stale = () => mine !== attempt.current;
      setSource({ kind: "opening", proxy: route.proxy, need: route.need });
      try {
        const n = await unwrap(route.proxy ? commands.openReviewClipProxy(path) : commands.openReviewClip(path));
        if (stale()) return;
        let src = reviewClipUrl(n);
        if (route.blob) {
          src = await blobUrl(src);
          if (stale()) return URL.revokeObjectURL(src);
        }
        setSource({ kind: "ready", src, route, startAt, play });
      } catch (e: unknown) {
        if (stale()) return;
        if (e instanceof IpcError && e.kind === "notFound") return clipFileGone(path);
        const what = route.proxy ? "Could not make a copy this player can show" : "Could not open the clip";
        setSource({ kind: "failed", message: sentence(`${what}: ${errorMessage(e)}`), details: errorDetails(e) });
      }
    },
    [setSource],
  );

  /** Drops pending answers and frees the blob. */
  const close = useCallback(() => {
    attempt.current++;
    setSource(OPENING);
  }, [setSource]);

  useEffect(() => {
    if (!clipPath) return;
    const mine = attempt.current;
    const settings = unwrap(commands.getPreviewSettings()).then(
      (s) => s.mode,
      () => "auto" as const,
    );
    // Without an answer it plays as it is, and the player says what it can't show.
    const checked = downloaded ? unwrap(commands.checkReviewVideo(clipPath)).catch(() => null) : null;
    void Promise.all([settings, checked]).then(([m, need]) => {
      if (mine !== attempt.current) return;
      mode.current = m;
      void open(clipPath, { ...routes.first(clipPath, downloaded, m, need), need }, 0, false);
    });
    return close;
  }, [clipPath, downloaded, open, close]);

  /** The video cannot be watched: take the next route the setting allows. */
  const onUnplayable = useCallback(
    ({ kind, reason }: Unplayable) => {
      const cur = current.current;
      if (cur.kind !== "ready" || !clipPath) return;
      const { t, playing } = useClipPlayback.getState();
      if (kind === "load" && !cur.route.blob) {
        console.warn(`clip editor: the video element cannot load the clip (${reason}); fetching it first`);
        routes.learn(clipPath, downloaded, { blob: true });
        return void open(clipPath, { ...cur.route, blob: true }, t, playing);
      }
      if (!cur.route.proxy && mode.current !== "original") {
        console.warn(`clip editor: the clip's own video cannot be watched here (${reason}); using its H.264 copy`);
        routes.learn(clipPath, downloaded, { proxy: true });
        return void open(clipPath, { ...cur.route, proxy: true }, t, playing);
      }
      // The proxy is as good as it gets: a slow one is still better than none.
      if (kind !== "slow") setSource({ kind: "failed", message: "This player cannot show the clip.", details: reason });
    },
    [clipPath, downloaded, open, setSource],
  );

  return { source, onUnplayable };
}
