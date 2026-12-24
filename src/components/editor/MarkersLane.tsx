import { Flag, TriangleAlert, Trophy, type LucideIcon } from "lucide-react";
import type { Marker } from "../../bindings";
import { formatTimecode } from "../../lib/format";
import { timeToPx, type LaneView } from "../../lib/laneGeometry";
import { markerName } from "../../lib/markers";
import { useView } from "../../state/view";

/** By kind; every other kind is a flag. */
const ICONS: Record<string, LucideIcon> = { achievement: Trophy, error: TriangleAlert };
/** What the line and the icon take, and the least room for a title beside them, px. */
const ICON_ROOM_PX = 19;
const MIN_TITLE_PX = 24;

/** The markers with icon and title, cut off at the next marker. One that stands too close to the next is only its line. */
export function MarkersLane({ markers, view, width }: { markers: readonly Marker[]; view: LaneView; width: number }) {
  const placed = markers
    .map((marker) => ({ marker, x: Math.round(timeToPx(view, width, marker.videoTimeS)) }))
    .sort((a, b) => a.x - b.x);
  return placed.map(({ marker, x }, i) => {
    const room = (placed[i + 1]?.x ?? Infinity) - x;
    // Its title can still reach into view from the left.
    if (x > width || x + Math.min(room, width) < 0) return null;
    const Icon = ICONS[marker.kind] ?? Flag;
    const name = markerName(marker);
    return (
      <button
        key={`${marker.videoTimeS}-${i}`}
        type="button"
        data-row
        className={`marker-pin marker-${marker.kind}`}
        style={{ left: x, maxWidth: Math.max(4, Math.min(room - 2, width)) }}
        aria-label={`${name}, ${formatTimecode(marker.videoTimeS)}`}
        data-tip={`${name} · ${formatTimecode(marker.videoTimeS, 1)}`}
        onClick={(e) => {
          e.preventDefault();
          useView.getState().seek(marker.videoTimeS);
        }}
      >
        {room >= ICON_ROOM_PX && <Icon size={13} aria-hidden />}
        {room >= ICON_ROOM_PX + MIN_TITLE_PX && <span className="truncate">{name}</span>}
      </button>
    );
  });
}
