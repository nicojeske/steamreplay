import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type PreviewMode } from "../../bindings";
import { sentence } from "../../lib/failure";
import { errorDetails, errorMessage, Failure, IpcError, unwrap } from "../../lib/ipc";
import { REPLAY_IS_CUSTOM_SCHEME, reviewClipUrl } from "../../lib/replay";
import { clipFileGone } from "../../state/clipDownloads";
import type { Unplayable } from "./ClipStage";
import { useClipPlayback } from "./playback";

/**
 * What this webview needs. `blob`: files are fetched into a blob first. Always so on Linux: the
 * AppImage's WebKit cannot load `replay://` into a video element, and elsewhere the video often hung
 * for good after a jump past the loaded part (#121, F2). On Windows it is learnt when a URL fails.
 * `proxy`, learnt once per app run: the webview cannot show the clips' own video (no picture, or
 * too slow), so clips open with the proxy.
 */
const learnt = { blob: REPLAY_IS_CUSTOM_SCHEME, proxy: false };

/** How the file reaches the video element, and which file it is. */
type Route = { proxy: boolean; blob: boolean };

export type ClipSource =
  /** `proxy`: the H.264 copy is being made, which can take a while. */
  | { kind: "opening"; proxy: boolean }
  /** `startAt` and `play` carry the playback over when another route takes over. */
  | { kind: "ready"; src: string; route: Route; startAt: number; play: boolean }
  | { kind: "failed"; message: string; details?: string };

const OPENING: ClipSource = { kind: "opening", proxy: false };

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
 * picture or decodes too slowly. Follows the preview's playback setting: Transcode always uses
 * the proxy, Original never does. Without a file, `null`, it stays "opening"; one that is gone is told
 * to `clipFileGone`.
 */
export function useClipSource(clipPath: string | null) {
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
    async (path: string, route: Route, startAt: number, play: boolean) => {
      const mine = ++attempt.current;
      const stale = () => mine !== attempt.current;
      setSource({ kind: "opening", proxy: route.proxy });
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
    void unwrap(commands.getPreviewSettings()).then(
      (s) => s.mode,
      () => "auto" as const,
    ).then((m) => {
      if (mine !== attempt.current) return;
      mode.current = m;
      const proxy = m === "transcode" || (m === "auto" && learnt.proxy);
      void open(clipPath, { proxy, blob: learnt.blob }, 0, false);
    });
    return close;
  }, [clipPath, open, close]);

  /** The video cannot be watched: take the next route the setting allows. */
  const onUnplayable = useCallback(
    ({ kind, reason }: Unplayable) => {
      const cur = current.current;
      if (cur.kind !== "ready" || !clipPath) return;
      const { t, playing } = useClipPlayback.getState();
      if (kind === "load" && !cur.route.blob) {
        console.warn(`clip editor: the video element cannot load the clip (${reason}); fetching it first`);
        learnt.blob = true;
        return void open(clipPath, { ...cur.route, blob: true }, t, playing);
      }
      if (!cur.route.proxy && mode.current !== "original") {
        console.warn(`clip editor: the clip's own video cannot be watched here (${reason}); using its H.264 copy`);
        learnt.proxy = true;
        return void open(clipPath, { proxy: true, blob: learnt.blob }, t, playing);
      }
      // The proxy is as good as it gets: a slow one is still better than none.
      if (kind !== "slow") setSource({ kind: "failed", message: "This player cannot show the clip.", details: reason });
    },
    [clipPath, open, setSource],
  );

  return { source, onUnplayable };
}
