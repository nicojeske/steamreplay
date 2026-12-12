# SteamReplay

Finds the good moments in Steam Game Recording footage and turns them into clips.

## Language

**Recording**:
One Steam Game Recording session (background recording or saved clip) as Steam stores it on disk.
_Avoid_: Session (in user-facing text), video, footage

**Moment**:
A candidate time range in a recording that a detector proposes as possibly good, such as a laugh or a loud part, with a guess at its highlight kind. A moment has not been chosen by anyone yet.
_Avoid_: Spike (code-only legacy name), highlight, candidate

**Moment pool**:
The moments offered for one recording: a fixed number per hour, shared out between the highlight kinds, plus every marker. The app and Claude see the same pool.
_Avoid_: Candidate list, shortlist, fused ranking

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
A stretch of a recording selected as worth keeping, by a person or Claude, with its kind, its reason and its own clip. The unit a recap is built from.
_Avoid_: Best moment, pick, clip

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

**Judge**:
Whoever rates moments to measure detection, as opposed to gathering highlights: a fixed, versioned Claude setup whose ratings compare detectors rather than count as exact truth.
_Avoid_: Labeller, grader, operator

**Eval snapshot**:
What is kept of a recording so detection can still be measured on it after Steam deletes the recording: its sound, markers, transcript, detector results and the judge's ratings, without the picture.
_Avoid_: Eval set entry, backup, archive

**Label**:
A person's rating of a moment (good, meh, bad, or missed) used to measure and improve detection.
_Avoid_: Annotation, rating (as a noun for the stored thing)
