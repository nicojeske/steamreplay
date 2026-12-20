import { useEffect, useMemo, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { commands, type Progress, type WaveformMeta } from "../../bindings";
import { errorMessage, unwrap } from "../../lib/ipc";
import { clipTiles, type WaveformTiles } from "../../lib/waveform";
import { useView } from "../../state/view";

/**
 * The waveform of the Clip's file at `clipPath`: decoded once (then read from the waveform cache),
 * `null` while it decodes, without a local file, or when its audio can't be decoded (ffmpeg missing,
 * no audio track). The lane then leaves the waveform row out; nothing else depends on it.
 */
export function useClipWaveform(clipPath: string | null): WaveformTiles | null {
  const [loaded, setLoaded] = useState<{ path: string; meta: WaveformMeta } | null>(null);
  // Clearing caches in Settings drops the cached waveform: decode it again.
  const cacheSeq = useView((s) => s.cacheSeq);

  useEffect(() => {
    if (!clipPath) return;
    const jobId = crypto.randomUUID();
    let active = true;
    // Progress is not shown: the lane simply gains the row when the decode is done.
    const progress = new Channel<Progress>();
    unwrap(commands.analyzeClipAudio(clipPath, jobId, progress))
      .then((meta) => active && setLoaded({ path: clipPath, meta }))
      .catch((e: unknown) => {
        if (active) console.warn(`no waveform for ${clipPath}: ${errorMessage(e)}`);
      });
    return () => {
      active = false;
      void commands.cancelJob(jobId);
    };
  }, [clipPath, cacheSeq]);

  return useMemo(() => (loaded && loaded.path === clipPath ? clipTiles(loaded.path, loaded.meta) : null), [loaded, clipPath]);
}
