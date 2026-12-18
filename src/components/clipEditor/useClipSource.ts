import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type PreviewMode } from "../../bindings";
import { errorMessage, unwrap } from "../../lib/ipc";
import { reviewClipUrl } from "../../lib/replay";
import { useClipPlayback } from "./playback";

/** Clips (by path) whose own file this webview could not show: they open with the proxy right away. */
const needsProxy = new Set<string>();

export type ClipSource =
  /** `proxy`: the H.264 copy is being made, which can take a while. */
  | { kind: "opening"; proxy: boolean }
  /** `startAt` and `play` carry the playback over when the proxy replaces the clip's own file. */
  | { kind: "ready"; src: string; proxy: boolean; startAt: number; play: boolean }
  | { kind: "failed"; message: string };

/**
 * What the clip editor plays: the clip's own file (usually HEVC, as Steam recorded it) when the
 * webview can show it, else its proxy, a 720p H.264 copy (`open_review_clip_proxy`). Follows the
 * preview's playback setting: Auto tries the file first, Transcode always uses the proxy, Original
 * never does.
 */
export function useClipSource(clipPath: string | null) {
  const initial: ClipSource = clipPath ? { kind: "opening", proxy: false } : { kind: "failed", message: "The clip file is gone." };
  const [source, setState] = useState<ClipSource>(initial);
  /** The source as last set, for callbacks that run after an await. */
  const current = useRef<ClipSource>(initial);
  const setSource = useCallback((s: ClipSource) => {
    current.current = s;
    setState(s);
  }, []);
  const mode = useRef<PreviewMode>("auto");
  const live = useRef(true);

  const openProxy = useCallback((path: string, startAt: number, play: boolean) => {
    setSource({ kind: "opening", proxy: true });
    unwrap(commands.openReviewClipProxy(path)).then(
      (n) => live.current && setSource({ kind: "ready", src: reviewClipUrl(n), proxy: true, startAt, play }),
      (e: unknown) => live.current && setSource({ kind: "failed", message: `Could not make a copy this player can show: ${errorMessage(e)}` }),
    );
  }, [setSource]);

  useEffect(() => {
    live.current = true;
    if (!clipPath) return;
    void (async () => {
      mode.current = await unwrap(commands.getPreviewSettings()).then(
        (s) => s.mode,
        () => "auto" as const,
      );
      if (!live.current) return;
      if (mode.current === "transcode" || (mode.current === "auto" && needsProxy.has(clipPath))) return openProxy(clipPath, 0, false);
      unwrap(commands.openReviewClip(clipPath)).then(
        (n) => live.current && setSource({ kind: "ready", src: reviewClipUrl(n), proxy: false, startAt: 0, play: false }),
        (e: unknown) => live.current && setSource({ kind: "failed", message: errorMessage(e) }),
      );
    })();
    return () => {
      live.current = false;
    };
  }, [clipPath, openProxy, setSource]);

  /** The video element cannot show what it plays: switch to the proxy where the setting allows it. */
  const onUnplayable = useCallback(
    (reason: string) => {
      const cur = current.current;
      if (cur.kind !== "ready" || !clipPath) return;
      if (cur.proxy || mode.current === "original") return setSource({ kind: "failed", message: `This player cannot show the clip (${reason}).` });
      console.warn(`clip editor: the clip's own file does not play (${reason}); using its H.264 copy`);
      needsProxy.add(clipPath);
      const { t, playing } = useClipPlayback.getState();
      openProxy(clipPath, t, playing);
    },
    [clipPath, openProxy, setSource],
  );

  return { source, onUnplayable };
}
