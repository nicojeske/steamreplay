import { Library, ListTodo } from "lucide-react";
import { useShortcut } from "../../lib/shortcuts";
import { useJobList } from "../../state/jobs";
import { toggleLeftPanel } from "../../state/panels";
import { useUi } from "../../state/ui";
import { useFit } from "../../state/windowFit";
import { Rail, RailButton } from "./Rail";

/** Each icon shows or hides its panel in the left column, or over the rest where that has no room. Jobs has the number of failed ones, else of those under way. */
export function LeftRail() {
  const { leftHasRoom, floating } = useFit();
  const libraryOpen = useUi((s) => s.libraryOpen);
  const jobsOpen = useUi((s) => s.jobsOpen);
  const library = leftHasRoom ? libraryOpen : floating === "library";
  const jobs = leftHasRoom ? jobsOpen : floating === "jobs";
  const { failed, running, waiting } = useJobList();
  const underWay = running + waiting;
  const badge = failed > 0 ? { count: failed, failed: true, text: `${failed} failed` } : { count: underWay, failed: false, text: `${underWay} waiting or running` };
  useShortcut("library", () => toggleLeftPanel("library"));
  return (
    <Rail side="left">
      <RailButton side="left" label="Library" shortcut="library" icon={<Library size={18} />} lit={library} onClick={() => toggleLeftPanel("library")} />
      <RailButton side="left" label="Jobs" icon={<ListTodo size={18} />} lit={jobs} badge={badge.count > 0 ? badge : undefined} onClick={() => toggleLeftPanel("jobs")} />
    </Rail>
  );
}
