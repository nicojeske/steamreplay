import { Library, ListTodo } from "lucide-react";
import { useShortcut } from "../../lib/shortcuts";
import { useJobList } from "../../state/jobs";
import { toggleJobs, toggleLibrary } from "../../state/panels";
import { useUi } from "../../state/ui";
import { Rail, RailButton } from "./Rail";

/** Each icon shows or hides its panel in the left column. Jobs has the number of failed ones, else of those under way. */
export function LeftRail() {
  const library = useUi((s) => s.libraryOpen);
  const jobs = useUi((s) => s.jobsOpen);
  const { failed, running, waiting } = useJobList();
  const underWay = running + waiting;
  const badge = failed > 0 ? { count: failed, failed: true, text: `${failed} failed` } : { count: underWay, failed: false, text: `${underWay} waiting or running` };
  useShortcut("library", toggleLibrary);
  return (
    <Rail side="left">
      <RailButton side="left" label="Library" shortcut="library" icon={<Library size={18} />} lit={library} onClick={toggleLibrary} />
      <RailButton side="left" label="Jobs" icon={<ListTodo size={18} />} lit={jobs} badge={badge.count > 0 ? badge : undefined} onClick={toggleJobs} />
    </Rail>
  );
}
