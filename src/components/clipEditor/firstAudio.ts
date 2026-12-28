/** What of a `<video>` says which of the file's audio streams it plays. WebView2 lists none and plays the first. */
type WithAudioTracks = { audioTracks?: ArrayLike<{ enabled: boolean }> };

/** Plays the first audio stream of the file, which is the Mix of a Clip with Tracks, and no other. */
export function playFirstAudio(video: object) {
  // Not in TypeScript's own types of a media element.
  const { audioTracks } = video as WithAudioTracks;
  Array.from(audioTracks ?? []).forEach((track, i) => {
    if (track.enabled !== (i === 0)) track.enabled = i === 0;
  });
}
