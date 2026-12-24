import type { Marker } from "../bindings";

const KIND_NAMES: Record<string, string> = {
  achievement: "Achievement",
  error: "Recording error",
};

/**
 * What a Marker is called: its own title, else what its kind is called. A Steam text key (`#…`)
 * is no title, and neither is an achievement's internal name, which Rust puts in `title` for want of one.
 */
export function markerName({ kind, title, raw }: Pick<Marker, "kind" | "title" | "raw">): string {
  const internal = (raw as { achievement_name?: unknown } | null)?.achievement_name;
  if (title && !title.startsWith("#") && title !== internal) return title;
  return KIND_NAMES[kind] ?? "Marker";
}
