# SteamReplay

Finds the good moments in Steam Game Recording footage and turns them into clips.

## Language

**Recording**:
One Steam Game Recording session (background recording or saved clip) as Steam stores it on disk.
_Avoid_: Session (in user-facing text), video, footage

**Moment**:
A candidate time range in a recording that a detector proposes as possibly good, such as a laugh or a loud part, with a guess at its highlight kind. A moment has not been chosen by anyone yet.
_Avoid_: Spike (code-only legacy name), highlight, candidate

**Context page**:
A 30-minute stretch of a recording written out for Claude to read in time order: what was said, plus the signal and marker events where they happen.
_Avoid_: Dossier, chunk, excerpt

**Recording transcript**:
The machine-written text of what was said in a recording's voice chat, with times, read by gather runs.
_Avoid_: Transcript (on its own), subtitles, captions

**Marker**:
A point in a recording's timeline that Steam itself stores, such as a game event or a user bookmark.
_Avoid_: Bookmark, event

**Highlight**:
A stretch of a recording that a person chose as worth keeping, directly or by approving a suggestion, with its kind, its reason and its own clip. The unit a recap is built from.
_Avoid_: Best moment, pick, clip

**Suggestion**:
A stretch of a recording that Claude proposes as a highlight, with its kind, title and reason, but no clip. A person approves it, which saves it as a highlight, or ignores it, which keeps it on record so Claude doesn't suggest it again. Un-approving a highlight ignores it again and drops its clip.
_Avoid_: Proposed highlight, pick, candidate, rejected highlight

**Gather run**:
One pass in which Claude reads a whole recording and suggests moments from it. A recording counts as gathered once a run over it has finished, even if it suggested nothing.
_Avoid_: Analysis, scan, processing

**Gaming night**:
The recordings made from midday until 6 am the next morning, counted as one evening of play.
_Avoid_: Session, evening

**Highlight kind**:
What makes a highlight worth keeping: funny, hype, fail, story or other.
_Avoid_: Category, type, tag

**Clip**:
An MP4 cut from a recording: exported by the user, saved with a highlight, or saved in Steam by the user. A highlight's clip outlives its recording.
_Avoid_: Highlight, export

**Clip ledger**:
The record of the Clips SteamReplay exported from each recording (the export logs): where each file is, its range, its share link, and whether it is hidden from Recent exports. Recent exports and the uploads list read it.
_Avoid_: Export history, recent exports list

**Clip transcript**:
The Transcript Fireshare keeps for a clip SteamReplay uploaded: its speech split into turns by Speaker, which a person corrects and marks reviewed. Its Correction and Review state are Fireshare's terms.
_Avoid_: Transcript (on its own), subtitles

**Recap**:
A video assembled from several highlights, possibly from several recordings.
_Avoid_: Montage, compilation, highlight reel

**Label**:
A person's rating of a moment (good, meh, bad, or missed) used to measure and improve detection.
_Avoid_: Annotation, rating (as a noun for the stored thing)
