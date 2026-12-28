import { Popover } from "radix-ui";
import { useRef } from "react";
import { SlidersVertical } from "lucide-react";
import { BESIDE_APP } from "../../lib/shortcuts";
import { sameVolumes, TRACKS } from "../../lib/tracks";
import { saveAsDefault, setTrackVolume, useTrackVolumes } from "../../state/trackVolumes";
import { Button, IconButton } from "../ui/Button";
import { Slider } from "../ui/Slider";

/** The volumes of the open Recording's Tracks, for a Recording that has them. */
export function TrackSliders() {
  const { recording, volumes, defaults, failed } = useTrackVolumes();
  /** The sliders were opened with Enter or Space on the button, not by the mouse. */
  const byKeys = useRef(false);
  if (recording === null) return null;
  const changed = !sameVolumes(volumes, defaults);
  return (
    <Popover.Root onOpenChange={(open) => open && useTrackVolumes.setState({ wanted: true })}>
      <Popover.Trigger asChild>
        <IconButton
          label={changed ? "Track volumes (changed)" : "Track volumes"}
          icon={<SlidersVertical size={16} />}
          className={changed ? "is-active" : ""}
          onClick={(e) => (byKeys.current = e.detail === 0)}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover track-volumes"
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Track volumes"
          {...{ [BESIDE_APP]: "" }}
          // Not on the first slider, which would take ← and → from the player.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          // Back to the button only for someone who came from it by keys: else it would take Space from the player.
          onCloseAutoFocus={(e) => {
            if (!byKeys.current) e.preventDefault();
          }}
          // Stays while the user plays and seeks to hear the change.
          onInteractOutside={(e) => {
            if (e.target instanceof Element && e.target.closest(".column-middle")) e.preventDefault();
          }}
        >
          {TRACKS.map(({ key, name }) => (
            <div key={key} className="track-volume">
              <span className="track-volume-name">{name}</span>
              <Slider label={`${name} volume`} value={volumes[key]} min={0} max={100} onChange={(v) => setTrackVolume(key, v)} />
              <span className="track-volume-value num">{volumes[key]} %</span>
            </div>
          ))}
          <p className="muted track-volumes-note">
            {failed ? "The Tracks can't be played here, so you hear the Mix. Clips still get these volumes." : "For the preview and the clips of this recording."}
          </p>
          <Button size="sm" disabled={sameVolumes(volumes, defaults)} onClick={() => void saveAsDefault()}>
            Save as default
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
