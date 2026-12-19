# A gag video is made on demand from the kept members' clips

A gag video, the Recap of one running gag, is made only when the dev asks for it ("Make video"), never as a side effect of keeping or un-keeping a member. It is built from the clips of the running gag's kept members, in time order, not from the recording, so it still works after Steam rotated the recording out (the reason highlights own their clips, ADR-0002). It is always re-encoded with the Original preset, because the crossfade between members needs it, and written to the highlights folder next to the clips. Asking again after the running gag changed makes it again and replaces the file.

## Considered Options

- **Rebuild the video whenever a member is kept or un-kept**: the video would always be current, but every keep in a sweep would start a full re-encode of an hour-spanning gag, most of them thrown away by the next keep.
- **Cut it from the recording**: one encode from the source, no generation loss from re-encoding clips, but it breaks once Steam deletes the recording, which is exactly when the gag video is wanted.
- **Join the clips with a stream copy**: fast and lossless, but no crossfade, and the members' clips would have to share every encoding parameter.
