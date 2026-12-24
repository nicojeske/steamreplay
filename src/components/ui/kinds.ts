import { BookOpen, CircleDot, Flame, Laugh, Skull, type LucideIcon } from "lucide-react";
import type { Kind } from "../../bindings";

/** The icon of each highlight kind, the same in the list and on the timeline. */
export const KIND_ICON: Record<Kind, LucideIcon> = { funny: Laugh, hype: Flame, fail: Skull, story: BookOpen, other: CircleDot };

/** The colour of each highlight kind as line, icon or text. */
export const kindColour = (kind: Kind) => `var(--kind-${kind})`;

/** The colour of each highlight kind as the ground of a kept block, under `--on-fill`. */
export const kindFill = (kind: Kind) => `var(--fill-${kind})`;
