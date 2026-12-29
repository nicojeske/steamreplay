# SteamReplay

Finds the good moments in footage from Steam Game Recording and Nightcap and turns them into clips.

## Language

**Recording**:
One session of a game being recorded, as Steam (a background recording or a saved clip) or Nightcap stores it on disk.
_Avoid_: Session (in user-facing text), video, footage

**Recording's start**:
The first second a Recording ever had, also when that footage has been deleted since. Times that are stored count from it.
_Avoid_: Origin, zero

**Video time**:
Seconds from the first footage of a Recording that is still on disk: what the app shows and plays. When the oldest footage is deleted, the same moment has a smaller video time.
_Avoid_: Timeline time, playback time

**Offset**:
The seconds from the **Recording's start** to video time 0: how much of the oldest footage is gone. 0 while nothing was deleted.
_Avoid_: Shift, drift

**Moment**:
A candidate time range in a recording that a detector proposes as possibly good, such as a laugh or a loud part, with a guess at its highlight kind. A moment has not been chosen by anyone yet.
_Avoid_: Spike (code-only legacy name), highlight, candidate

**Context page**:
A 30-minute stretch of a recording written out for Claude to read in time order: what was said, plus the signal and marker events where they happen.
_Avoid_: Dossier, chunk, excerpt

**Recording transcript**:
The machine-written text of what was said in a recording's voice chat, with times, read by gather runs. In a recording with separate Tracks it has the lines of the Mic and of the Voice Track and says which is which.
_Avoid_: Transcript (on its own), subtitles, captions

**Speaker guess**:
The Person whose Voice Profile best matches one line of a **Recording transcript**, if the score reaches the cutoff. Fireshare makes it from a short excerpt of the recording's audio. It is a guess: nobody confirms or corrects it. A line of the Mic Track never gets one: it is from **You are**.
_Avoid_: Speaker (that is Fireshare's per-clip voice in a **Clip transcript**), voice match, diarization

**You are**:
The Person on Fireshare who records on this PC, chosen in the settings. Everything on the Mic Track is theirs, and an upload of a Clip with **Tracks** names them as the one on the Mic. Until it is chosen, those lines say "Recorder".
_Avoid_: Me, own user, account

**Marker**:
A point in a recording's timeline that Steam or Nightcap itself stores, such as an achievement, a game event, or a point the player marked with a hotkey while playing.
_Avoid_: Bookmark, event

**Track**:
One of the four separate sounds that Nightcap records beside the **Mix**: Game, Mic (the person who recorded), Voice (the others in the voice chat) and Other. Each has its own volume, which is for the preview only: a Clip from such a Recording keeps all four as they were recorded, or has the **Mix** alone if one of them can't be read. A Steam recording has none, nor has a Nightcap recording in a format SteamReplay doesn't know.
_Avoid_: Channel, stream (in user-facing text)

**Mix**:
The sound of a recording as one: all of Nightcap's **Tracks** together, each as it was recorded, or the only sound of a Steam recording.
_Avoid_: Master, stream 1 (in user-facing text)

**Highlight**:
One or more **Segments** of a recording that a person chose as worth keeping, directly or by approving a **Suggestion**, with its kind, its reason and its own **Clip**. The unit a **Recap** is built from.
_Avoid_: Best moment, pick, clip

**Suggestion**:
One to three **Segments** of a recording that Claude proposes as a **Highlight**, with its kind, title and reason, but no clip. A person can cut it into more. A person approves it, which saves it as a highlight, or ignores it, which keeps it on record so Claude doesn't suggest it again. Un-approving a highlight ignores it again and drops its clip, unless it is undone right away.
_Avoid_: Proposed highlight, pick, candidate, rejected highlight

**Segment**:
One continuous range of a recording within a **Suggestion**, a **Highlight** or an exported **Clip**, such as the setup, the payoff or the reaction of one joke. Segments are in time order and apart from each other; the **Clip** plays them back to back, joined with a short crossfade. A person makes them for an export by cutting parts out of the selection. Claude suggests at most three, the last ending at most 3 minutes after the first starts; a person can cut a **Suggestion** into more in the app, without a limit. Stored counting from the recording's start, so that it stays on its footage when the oldest footage is deleted.
_Avoid_: Part, cut, range (for a stored segment, outside **Original range**)

**Original range**:
What the app calls the **Segments** a **Suggestion** had as Claude suggested it, after a person changed them. The button of this name puts them back, and a changed one says its range is no longer the suggested one. What is stored stays Segments.
_Avoid_: Original segments, reset

**Running gag**:
A joke that recurs within one recording, grouping at least two of its **Suggestions** or **Highlights** that lie more than 3 minutes apart, with a title and a reason. One started by a person begins with a single member and has no reason. It has no status of its own, and a record belongs to at most one running gag.
_Avoid_: Story, callback, thread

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

**Clip on Fireshare**:
A video on the Fireshare server, whoever uploaded it and from where: a **Clip** sent from SteamReplay, or one added to the server some other way, which need not be cut from a recording. To review and the clip editor call it a clip. Its Uploader is Fireshare's term.
_Avoid_: Video (in user-facing text, for the clip itself), upload (for another person's)

**Clipped**:
Said of a **Moment** or a selection when at least half of its length is in **Clips** of its recording: **Highlights** and exported **Clips**, including ones still being made.
_Avoid_: Covered, exported, done

**Clip ledger**:
The record of the Clips SteamReplay exported from each recording (the export logs): where each file is, its range and the **Segments** in it, the encode options it was made with, whether it has **Tracks** or had to do without because one couldn't be read, its share link, the title given on upload, and whether it is hidden from Recent exports. Recent exports and the uploads list read it.
_Avoid_: Export history, recent exports list

**Clip transcript**:
The Transcript Fireshare keeps for a clip, whoever uploaded it and from where: its speech split into turns by Speaker, which a person corrects and marks reviewed. Its Correction and Review state are Fireshare's terms.
_Avoid_: Transcript (on its own), subtitles

**Recorder**:
In a **Clip transcript** that Fireshare made from the **Tracks**, the Speaker who is everything on the Mic Track, and the Person Fireshare has for them on that clip. Fireshare works out who it is, and a Reviewer can correct or clear it; it need not be **You are** on this PC. The clip editor labels a Recorder without a name "Recorder".
_Avoid_: Mic speaker, uploader

**Crosstalk**:
Words of two different Speakers overlapping in time, where people talk over each other. One Speaker's own words never overlap. Fireshare's term; see nicojeske/fireshare `docs/adr/0001-crosstalk-in-corrections.md`.
_Avoid_: Overlap (on its own), interruption

**Recap**:
A video assembled from several highlights, possibly from several recordings. A gag video is the Recap of one **Running gag**, made from its kept members' **Clips**.
_Avoid_: Montage, compilation, highlight reel

**Job**:
One piece of work SteamReplay does in the background that makes a **Clip** or a gag video, sends one to Fireshare, or both. It runs on when another recording is opened. Finding a recording's **Moments** is not a job, nor is a **Clip transcript** being made on Fireshare, nor the download of a clip's video for its review.
_Avoid_: Task, process, export (for the work itself)

**Label**:
A person's rating of a moment (good, meh, bad, or missed) used to measure and improve detection.
_Avoid_: Annotation, rating (as a noun for the stored thing)
