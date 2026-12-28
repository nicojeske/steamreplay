import { expect, test } from "vitest";
import { playFirstAudio } from "./firstAudio";

const enabled = (tracks: { enabled: boolean }[]) => tracks.map((t) => t.enabled);

test("of a file with several sounds, the first one plays and no other", () => {
  const audioTracks = [{ enabled: false }, { enabled: false }, { enabled: true }];
  playFirstAudio({ audioTracks });
  expect(enabled(audioTracks)).toEqual([true, false, false]);
});

test("a track that is as it should be isn't set again, which would make the player start over", () => {
  const writes: boolean[] = [];
  const audioTracks = [{ get enabled() { return true; }, set enabled(v: boolean) { writes.push(v); } }];
  playFirstAudio({ audioTracks });
  expect(writes).toEqual([]);
});

test("a webview that doesn't list audio tracks is left alone", () => {
  expect(() => playFirstAudio({})).not.toThrow();
});
