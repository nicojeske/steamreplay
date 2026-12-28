// Opening a recording: what is read of it, and what starts over with it.

import { commands, type SessionDetail } from "../bindings";
import { unwrap } from "../lib/ipc";
import { useHighlightCounts } from "./highlightCounts";
import { openTracks, readDefaults } from "./trackVolumes";
import { useUi, type TopTab } from "./ui";
import { setVideoStart, videoStart } from "./videoStart";
import { useView } from "./view";

/** The recording shown last. Read again, or back from the clip editor, it is no new one. */
let shownId: string | null = null;
/** Its `offsetS` when it was last read here: the view's times are at that, whoever else read it since. */
let shownOffsetS = 0;

/**
 * Highlights if recording `id` has any, else Moments. The Library's counts tell, but they leave out
 * a recording whose highlights can't be read: that one opens on Highlights too, where it says so.
 */
async function openingTab(id: string): Promise<TopTab> {
  if (useHighlightCounts.getState().counts[id]) return "highlights";
  return unwrap(commands.getHighlights(id, videoStart(id))).then(
    (listing) => (listing.records.length > 0 ? "highlights" : "moments"),
    () => "highlights",
  );
}

/**
 * Reads recording `id`. `show` is for the caller to run right before it shows it, unless another one
 * was picked meanwhile: for a recording that wasn't open it resets the view, so that the player can
 * seek at once, and picks the tab. For the open one, whose oldest footage may be trimmed since, all
 * times move to where their footage is now.
 */
export async function readRecording(id: string): Promise<{ detail: SessionDetail; show: () => void }> {
  const [[detail, defaults], topTab] = await Promise.all([
    unwrap(commands.getSession(id)).then(async (detail) => [detail, await readDefaults(detail)] as const),
    shownId === id ? null : openingTab(id),
  ]);
  const show = () => {
    setVideoStart(id, detail.offsetS);
    const byS = shownOffsetS - detail.offsetS;
    shownOffsetS = detail.offsetS;
    if (shownId === id) {
      if (byS !== 0) useView.getState().moveTimes(byS, detail.summary.durationS);
      return;
    }
    shownId = id;
    useView.getState().reset(detail.summary.durationS);
    openTracks(id, defaults);
    if (topTab) useUi.getState().set({ topTab });
  };
  return { detail, show };
}
