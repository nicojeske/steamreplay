import { beforeEach, describe, expect, it } from "vitest";
import type { QueueEntry } from "../lib/reviewState";
import { closeClipEditor, openClipEditor, useClipEditor } from "./clipEditor";

const entry = (videoId: string): QueueEntry => ({
  kind: "export",
  recording: "rec",
  title: videoId,
  clipPath: null,
  exists: false,
  url: `https://clips.example.com/w/${videoId}`,
  videoId,
});

beforeEach(() => useClipEditor.setState({ entry: null }));

describe("clip editor store", () => {
  it("closes the clip it is asked to close", () => {
    openClipEditor(entry("aa"));
    closeClipEditor("aa");
    expect(useClipEditor.getState().entry).toBeNull();
  });

  it("leaves another clip open when a late close for an earlier clip arrives", () => {
    openClipEditor(entry("aa"));
    openClipEditor(entry("bb"));
    closeClipEditor("aa");
    expect(useClipEditor.getState().entry?.videoId).toBe("bb");
  });
});
