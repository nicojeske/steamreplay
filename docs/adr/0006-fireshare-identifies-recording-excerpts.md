# Fireshare identifies Recording excerpts

Speaker guesses for a Recording transcript come from Fireshare. SteamReplay cuts one short excerpt of the recording's audio per Context-page line, sends them in batches to a Fireshare lookup route, and gets back the best-matching Person for each excerpt, or none. The voice fingerprints (the Voice Profiles' embeddings) never leave the Fireshare server, and Fireshare keeps nothing from a lookup: no audio, no Speakers, no voice samples. Voice Profiles only learn from reviewed clips where a person named the Speakers.

The guesses are fetched once per Recording by `steamreplay-cli analyze` and cached. Pages and the approve picker read the cache and never call Fireshare. When Fireshare isn't connected or doesn't answer, the recording simply has no names.

## Considered Options

- **Export the Voice Profiles and match locally, with ECAPA through ONNX in core**: no server round trip and it works offline. But the fingerprints would leave the server, which the group's consent doesn't cover, and our embeddings would have to match Fireshare's PyTorch ones almost exactly for its centroids and its 0.35 cutoff to mean anything.
- **Separate speakers locally without names (diarization)**: no server needed. But it duplicates what Fireshare already does, gives "speaker A" and "speaker B" instead of people, and can't fill the approve picker's people.

## Consequences

- Names need a reachable, up-to-date Fireshare at gather time. Without one the `speakers` step is skipped, the gather goes on, and the next `analyze` tries again.
- The excerpt audio goes to the group's own Fireshare, which already receives the clips.
- Guesses don't improve by themselves when Voice Profiles do: `analyze --refetch-speakers` fetches them again.
