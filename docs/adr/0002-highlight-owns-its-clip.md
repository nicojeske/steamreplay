# Saving a highlight exports its clip; no clip, no highlight

Steam rotates background recordings out (the M14/M15 labelled sessions' videos are already gone), so a highlight that only points at a time range in a recording can lose its footage before a recap is made. Saving a highlight therefore also exports its clip: a stream copy snapped to keyframes, written to a highlights folder that SteamReplay owns, kept apart from the user's exports. If the export fails, the save fails, so every kept highlight has footage. Un-approving a highlight (it becomes an ignored suggestion) deletes its clip but keeps the record; approving it again, with the same or a new range, exports the clip again.

## Considered Options

- **Metadata only, preserve footage later**: cheaper and never fails on ffmpeg, but a gaming night's highlights can quietly lose their footage.
- **Save without a clip and retry the export later**: keeps the metadata, but leaves highlights without footage, and every consumer then has to handle that case.

## Consequences

The CLI needs ffmpeg outside Tauri, and highlight clips take disk space.

Claude's suggestions are not highlights and have no clip. Approving one in the app saves it as a highlight, so the export, and the failure when it fails, happens at approval. Claude can suggest many moments without filling the disk.
