# Saving a highlight exports its clip; no clip, no highlight

Steam rotates background recordings out (the M14/M15 labelled sessions' videos are already gone), so a highlight that only points at a time range in a recording can lose its footage before a recap is made. Saving a highlight therefore also exports its clip: re-encoded at exactly the saved range with the Original preset (HEVC at the source size and frame rate, CRF 22), written to a highlights folder that SteamReplay owns, kept apart from the user's exports. If the export fails, the save fails, so every kept highlight has footage. Un-approving a highlight (it becomes an ignored suggestion) deletes its clip but keeps the record; approving it again, with the same or a new range, exports the clip again.

**Amended 2026-12-13:** the clip used to be a stream copy snapped outward to keyframes (whole chunks of about 3 s). A suggestion trimmed before approving then kept the untrimmed footage, so the user exported it again by hand to get the cut they had chosen. Trimmed ranges have to show up in the clip, so approving re-encodes the exact range. Clips kept before this change stay as they are.

**Amended 2026-12-19:** a highlight is 1 to 3 segments (spec #97): a joke's setup and its payoff can sit apart in the recording, with dead talk between them. The clip is the saved segments: each cut exactly with the Original preset, joined in time order with a crossfade of 0.3 s in picture and sound, so it is about 0.3 s shorter than the segments for each join. A segment shorter than the crossfade is cut in without one. A highlight of one segment is exported exactly as before.

**Amended 2026-12-23:** 3 segments is Claude's limit, checked where suggestions come in through the CLI (with the 180 s from the first start to the last end). A person can cut parts out of a suggestion in the app before approving it (spec #123), into any number of segments; the clip joins them all in the same way. A cut leaves no piece shorter than the crossfade.

**Amended 2026-12-24:** un-approving deletes the clip only once its Undo has passed (spec #177). Until then the clip is set aside in `clips/set-aside`, and no record names it. Undo puts the same file back, so it needs no export and works after Steam has deleted the recording. The clip is deleted when the message with the Undo goes, or at the next start of the app if it quit before. No clip, no highlight still holds: the record stops being kept before its clip is set aside, and is kept again only after the clip is back.

## Considered Options

- **Metadata only, preserve footage later**: cheaper and never fails on ffmpeg, but a gaming night's highlights can quietly lose their footage.
- **Save without a clip and retry the export later**: keeps the metadata, but leaves highlights without footage, and every consumer then has to handle that case.

## Consequences

The CLI needs ffmpeg outside Tauri, and highlight clips take disk space.

Claude's suggestions are not highlights and have no clip. Approving one in the app saves it as a highlight, so the export, and the failure when it fails, happens at approval. Claude can suggest many moments without filling the disk.
