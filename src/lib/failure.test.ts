import { describe, expect, it } from "vitest";
import { couldNot, sentence, withDetails } from "./failure";

describe("couldNot", () => {
  it("says what failed, for which clip and why", () => {
    expect(couldNot("upload", "Party time", "Fireshare had an error (500)")).toBe("Could not upload “Party time”: Fireshare had an error (500).");
    expect(couldNot("save the clip", "Ace!", "The disk is full.")).toBe("Could not save the clip of “Ace!”: The disk is full.");
  });

  it("leaves the name out where it stands beside the sentence", () => {
    expect(couldNot("upload", null, "Fireshare had an error (500)")).toBe("Could not upload: Fireshare had an error (500).");
    expect(couldNot("make the video", null, "disk full")).toBe("Could not make the video: disk full.");
  });
});

it("ends a sentence once", () => {
  expect(["Gone", "Gone.", "Gone?"].map(sentence)).toEqual(["Gone.", "Gone.", "Gone?"]);
});

it("copies the sentence, and the details when there are some", () => {
  expect(withDetails("It failed.", "HTTP 500: boom")).toBe("It failed.\n\nHTTP 500: boom");
  expect(withDetails("It failed.", undefined)).toBe("It failed.");
});
