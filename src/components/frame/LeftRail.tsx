import { Library } from "lucide-react";
import { useShortcut } from "../../lib/shortcuts";
import { toggleLibrary } from "../../state/panels";
import { useUi } from "../../state/ui";
import { Rail, RailButton } from "./Rail";

/** Each icon shows or hides its panel in the left column. */
export function LeftRail() {
  const library = useUi((s) => s.libraryOpen);
  useShortcut("library", toggleLibrary);
  return (
    <Rail side="left">
      <RailButton side="left" label="Library" shortcut="library" icon={<Library size={18} />} lit={library} onClick={toggleLibrary} />
    </Rail>
  );
}
