import { useEffect, useMemo, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { commands, type Progress, type WaveformMeta } from "../../bindings";
import { errorMessage, unwrap } from "../../lib/ipc";
import { clipTiles, type WaveformTiles } from "../../lib/waveform";
import { useView } from "../../state/view";

/**
 * The waveform of the Clip's file at `clipPath`: decoded once (then read from the waveform cache),
 * `waveform` is `null` until then. Without `audio` there will be none: no local file, or its sound
 * can't be decoded (ffmpeg missing, no audio track). There is no Audio track then; nothing else
 * depends on it.
 */
export function useClipWaveform(clipPath: string | null): { waveform: WaveformTiles | null; audio: boolean } {
  const [loaded, setLoaded] = useState<{ path: string; meta: WaveformMeta } | null>(null);
  /** The file whose sound could not be decoded. */
  const [failed, setFailed] = useState<string | null>(null);
  // Clearing caches in Settings drops the cached waveform: decode it again.
  const cacheSeq = useView((s) => s.cacheSeq);

  useEffect(() => {
    if (!clipPath) return;
    const jobId = crypto.randomUUID();
    let active = true;
    // Progress is not shown: the track is empty until the decode is done.
    const progress = new Channel<Progress>();
    unwrap(commands.analyzeClipAudio(clipPath, jobId, progress))
      .then((meta) => {
        if (!active) return;
        setLoaded({ path: clipPath, meta });
        setFailed(null);
      })
      .catch((e: unknown) => {
        if (!active) return;
        console.warn(`no waveform for ${clipPath}: ${errorMessage(e)}`);
        setFailed(clipPath);
      });
    return () => {
      active = false;
      void commands.cancelJob(jobId);
    };
  }, [clipPath, cacheSeq]);

  const waveform = useMemo(() => (loaded && loaded.path === clipPath ? clipTiles(loaded.path, loaded.meta) : null), [loaded, clipPath]);
  return { waveform, audio: clipPath !== null && failed !== clipPath };
}
