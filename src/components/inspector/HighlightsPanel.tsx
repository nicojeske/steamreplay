import type { SessionDetail } from "../../bindings";
import { useUi } from "../../state/ui";
import type { Analysis } from "../editor/useAnalysis";
import { Panel } from "../frame/Panel";
import { HighlightsTab } from "./HighlightsTab";
import { MomentsTab } from "./MomentsTab";

/** The upper panel of the right column. Which tab it shows decides what N, P, A and X mean (`topTab`). */
export function HighlightsPanel({ detail, analysis }: { detail: SessionDetail; analysis: Analysis }) {
  const tab = useUi((s) => s.topTab);
  return (
    <Panel
      label="Highlights and Moments"
      tabs={{
        value: tab,
        onChange: (topTab) => useUi.getState().set({ topTab }),
        items: [
          { value: "highlights", label: "Highlights", content: <HighlightsTab detail={detail} /> },
          {
            value: "moments",
            label: "Moments",
            count: analysis.spikes.length + detail.markers.length,
            keep: true,
            content: <MomentsTab detail={detail} analysis={analysis} />,
          },
        ],
      }}
    />
  );
}
