import { describe, expect, it } from "vitest";
import type { ChangedBy } from "../bindings";
import { formatRelativeDate } from "./format";
import { IpcError } from "./ipc";
import { refusalNotice, RESET_NOTICE } from "./refusal";

const outdated = (changed: Partial<ChangedBy>) =>
  new IpcError({ kind: "correctionOutdated", message: "The clip was changed since you loaded it.", changedBy: { name: "Tim", byYou: false, at: null, ...changed } });
const NOW = new Date(2026, 11, 20, 22, 0);
const AT = new Date(2026, 11, 20, 21, 5).toISOString();

describe("the notice after a refused save", () => {
  it("says who changed the clip, and when", () => {
    expect(refusalNotice(outdated({ at: AT }), null, undefined, NOW)).toBe(
      `Tim changed this clip (${formatRelativeDate(AT, NOW)}). The editor loaded that version; your last edit was not saved.`,
    );
    expect(refusalNotice(outdated({ name: null }), null)).toBe("Someone changed this clip. The editor loaded that version; your last edit was not saved.");
  });

  it("never names you to yourself", () => {
    const yours = outdated({ name: "Nico", byYou: true, at: AT });
    expect(refusalNotice(yours, null)).toBe("This clip was changed since you loaded it. The editor loaded the current version; your last edit was not saved.");
    // A name of yours went into somebody else's Correction, so yours was the last save.
    expect(refusalNotice(yours, "Tim")).toBe("Tim changed this clip since you loaded it. The editor loaded the current version; your last edit was not saved.");
  });

  it("says that nothing was reverted", () => {
    expect(refusalNotice(outdated({}), null, "nothing was reverted")).toBe("Tim changed this clip. The editor loaded that version; nothing was reverted.");
  });

  it("says that the clip was transcribed again, by nobody", () => {
    const refusal = new IpcError({ kind: "transcriptOutdated", message: "The clip was transcribed again since this version was loaded." });
    expect(refusalNotice(refusal, "Tim")).toBe("This clip was transcribed again since you loaded it. The editor loaded the new transcript; your last changes were not saved.");
  });

  it("is the reset notice for a Correction that is gone", () => {
    expect(refusalNotice(new IpcError({ kind: "correctionReset", message: "The correction was reset." }), "Tim")).toBe(RESET_NOTICE);
  });
});
