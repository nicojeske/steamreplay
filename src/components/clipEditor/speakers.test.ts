import { describe, expect, it } from "vitest";
import { fromTranscript } from "../../lib/correctionModel";
import { speakerColor, speakerName, speakerNumberName } from "./speakers";

const nobody = fromTranscript(null);
const person = (id: number) => `Person ${id}`;

describe("the Mic's Speaker", () => {
  it('is "Recorder" while it has no Person', () => {
    expect(speakerName(nobody, person, "mic")).toBe("Recorder");
    expect(speakerNumberName("mic")).toBe("Recorder");
  });

  it("shows its Person once it has one", () => {
    expect(speakerName({ ...nobody, persons: { mic: 3 } }, person, "mic")).toBe("Person 3");
  });

  it("has a colour no other Speaker has", () => {
    const others = Array.from({ length: 20 }, (_, i) => speakerColor(`speaker_${i}`));
    expect(others).not.toContain(speakerColor("mic"));
  });
});

describe("any other Speaker", () => {
  it('is "Speaker n" with its own colour', () => {
    expect(speakerName(nobody, person, "speaker_1")).toBe("Speaker 2");
    expect(speakerColor("speaker_1")).toBe("var(--speaker-2)");
  });
});
