import type { Gag } from "../bindings";

/** What a running gag's header shows of its video, and which actions it offers. */
export type GagVideoView = {
  /** "Make video" is enabled: the gag has at least 2 kept members. */
  canMake: boolean;
  /** The tooltip of "Make video": what it does, or why it is disabled. */
  makeTitle: string;
  /** `made`: a video exists and is current; `stale`: members or their clips changed since; null: no video. */
  note: "made" | "stale" | null;
  /** `open` once it is on Fireshare; `upload` when it exists, is current, is not there and Fireshare is connected. */
  upload: { kind: "open"; url: string } | { kind: "upload" } | null;
};

/** `kept` kept members of `gag`; `stale` per the listing's `staleGagVideos`. */
export function gagVideoView(gag: Gag, kept: number, stale: boolean, connected: boolean): GagVideoView {
  const canMake = kept >= 2;
  const hasVideo = !!gag.video;
  const makeTitle = canMake
    ? hasVideo && stale
      ? "Make the video again from the kept members"
      : "Join the clips of the kept members into one video"
    : "A video needs at least 2 kept members";
  const upload = !hasVideo ? null : gag.fireshareUrl ? ({ kind: "open", url: gag.fireshareUrl } as const) : connected && !stale ? ({ kind: "upload" } as const) : null;
  return { canMake, makeTitle, note: !hasVideo ? null : stale ? "stale" : "made", upload };
}
