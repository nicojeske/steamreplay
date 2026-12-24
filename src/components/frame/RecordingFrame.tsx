import type { ReactNode } from "react";
import { LIMITS, useUi } from "../../state/ui";
import { Splitter } from "../ui/Splitter";
import { Panel } from "./Panel";
import { RightColumn } from "./RightColumn";
import { RightRail } from "./RightRail";

type Props = {
  /** The contents of the player's panel, or what fills the middle of an empty recording. */
  player: ReactNode;
  /** The contents of the timeline's panel, and the upper panel of the right column. An empty recording has neither. */
  timeline: ReactNode;
  top: ReactNode;
  /** The lower panel of the right column. */
  bottom: ReactNode;
  /** An empty recording has no media. */
  hasMedia: boolean;
};

/** The places of an open recording, which are the same while it opens: the player above the timeline, the right column and its rail. */
export function RecordingFrame({ player, timeline, top, bottom, hasMedia }: Props) {
  const timelineHeight = useUi((s) => s.timelineHeight);
  return (
    <>
      <div className="column column-middle">
        <Panel label="Player" className="player-panel">
          {player}
        </Panel>
        {hasMedia && (
          <>
            <Splitter
              axis="y"
              invert
              label="Resize the timeline"
              value={timelineHeight}
              min={LIMITS.timelineHeight[0]}
              max={Math.min(LIMITS.timelineHeight[1], Math.round(window.innerHeight * 0.55))}
              onChange={(v) => useUi.getState().set({ timelineHeight: v })}
            />
            <Panel label="Timeline" height={timelineHeight}>
              {timeline}
            </Panel>
          </>
        )}
      </div>
      <RightColumn top={hasMedia ? top : null} bottom={bottom} />
      <RightRail hasMedia={hasMedia} />
    </>
  );
}
