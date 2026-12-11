# SteamReplay

Finds the good moments in Steam Game Recording footage and turns them into clips.

## Language

**Recording**:
One Steam Game Recording session (background recording or saved clip) as Steam stores it on disk.
_Avoid_: Session (in user-facing text), video, footage

**Moment**:
A candidate time range in a recording that a detector proposes as possibly good, such as a laugh or a loud part. A moment has not been chosen by anyone yet.
_Avoid_: Spike (code-only legacy name), highlight, candidate

**Dossier**:
A moment presented for judging together with its evidence: detector scores, overlapping markers and what was said around it.
_Avoid_: Candidate card, context

**Transcript**:
The machine-written text of what was said in a recording's voice chat, with times.
_Avoid_: Subtitles, captions

**Marker**:
A point in a recording's timeline that Steam itself stores, such as a game event or a user bookmark.
_Avoid_: Bookmark, event

**Highlight**:
A moment that has been selected as worth keeping, by a person, a model or Claude, with the reason it was picked. The unit a recap is built from.
_Avoid_: Best moment, pick, clip

**Clip**:
An MP4 cut from a recording and exported, or a clip the user saved in Steam.
_Avoid_: Highlight, export

**Recap**:
A video assembled from several highlights, possibly from several recordings.
_Avoid_: Montage, compilation, highlight reel

**Label**:
A person's rating of a moment (good, meh, bad, or missed) used to measure and improve detection.
_Avoid_: Annotation, rating (as a noun for the stored thing)
