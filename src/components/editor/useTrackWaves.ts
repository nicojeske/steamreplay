import { useEffect, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { commands, type SessionDetail, type WaveformMeta } from "../../bindings";
import { IpcError, errorMessage, unwrap } from "../../lib/ipc";
import type { TrackKey } from "../../lib/tracks";
import type { TrackWave, TrackWaves } from "../../lib/trackLanes";
import { recordingTiles } from "../../lib/waveform";

/** The people first: they are what the lanes are for. */
const READ_ORDER: readonly TrackKey[] = ["mic", "voice", "game", "other"];

const READING: TrackWave = { kind: "reading" };

/**
 * The waveforms of the open Recording's Tracks, `null` if it has none. They are read one after the other once
 * `mix`, the Mix's layout, is there, and again for each new one: it was analysed anew then, for more footage or
 * for a cleared cache. What was read before stays until its new one is there.
 */
export function useTrackWaves(detail: SessionDetail, mix: WaveformMeta | null): TrackWaves | null {
  const id = detail.summary.id;
  const { separateTracks } = detail;
  const [waves, setWaves] = useState<TrackWaves>({ game: READING, mic: READING, voice: READING, other: READING });

  useEffect(() => {
    if (!separateTracks || !mix) return;
    const jobId = crypto.randomUUID();
    let active = true;
    const set = (track: TrackKey, wave: TrackWave) => active && setWaves((all) => ({ ...all, [track]: wave }));
    void (async () => {
      for (const track of READ_ORDER) {
        try {
          const meta = await unwrap(commands.analyzeAudio(id, track, jobId, new Channel()));
          set(track, { kind: "ready", tiles: recordingTiles(id, meta, track) });
        } catch (e) {
          if (!(e instanceof IpcError && e.kind === "cancelled")) set(track, { kind: "failed", message: errorMessage(e) });
        }
        if (!active) return;
      }
    })();
    return () => {
      active = false;
      void commands.cancelJob(jobId);
    };
  }, [id, separateTracks, mix]);

  return separateTracks ? waves : null;
}
