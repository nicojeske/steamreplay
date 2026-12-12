# SteamReplay

Finds the good moments in Steam Game Recording footage and turns them into clips.

## Language

**Recording**:
One Steam Game Recording session (background recording or saved clip) as Steam stores it on disk.
_Avoid_: Session (in user-facing text), video, footage

**Moment**:
A candidate time range in a recording that a detector proposes as possibly good, such as a laugh or a loud part, with a guess at its highlight kind. A moment has not been chosen by anyone yet.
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
A stretch of a recording that a person chose as worth keeping, directly or by approving a suggestion, with its kind, its reason and its own clip. The unit a recap is built from.
_Avoid_: Best moment, pick, clip

**Suggestion**:
A stretch of a recording that Claude proposes as a highlight, with its kind, title and reason, but no clip. A person approves it, which saves it as a highlight, or ignores it, which keeps it on record so Claude doesn't suggest it again.
_Avoid_: Proposed highlight, pick, candidate

**Rejected highlight**:
A highlight a person turned down. It stays on record so it isn't proposed again, but it no longer has a clip and no recap uses it.
_Avoid_: Deleted highlight, discarded pick

**Highlight kind**:
What makes a highlight worth keeping: funny, hype, fail, story or other.
_Avoid_: Category, type, tag

**Clip**:
An MP4 cut from a recording: exported by the user, saved with a highlight, or saved in Steam by the user. A highlight's clip outlives its recording.
_Avoid_: Highlight, export

**Recap**:
A video assembled from several highlights, possibly from several recordings.
_Avoid_: Montage, compilation, highlight reel

**Label**:
A person's rating of a moment (good, meh, bad, or missed) used to measure and improve detection.
_Avoid_: Annotation, rating (as a noun for the stored thing)
