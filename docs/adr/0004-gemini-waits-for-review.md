# Gemini waits until a clip is reviewed

Fireshare holds back the `gemini` step for every new clip until someone marks its Transcript reviewed. This applies however the clip came in: SteamReplay upload, web upload, public upload or folder scan. `ebur128`, `scribe` and `embed` still run straight away. `embed` has to, because the editor's suggested Persons come from its embeddings.

Two things release a held clip. **Mark reviewed** needs the review right on the clip and can be done with SteamReplay's API token. Since spec #192, everyone who may upload to Fireshare may review every clip there; before, it took edit rights. **Skip review** is for Fireshare admins only, in the web UI. Nothing releases a clip on a timer. Voice Profiles learn from a clip only when it is marked reviewed: saving, skipping and setting a Person write no VoiceSamples.

We chose this because Gemini reads the transcript and VoiceSamples copy a Speaker's embedding when the clip is confirmed. Correcting after the fact would mean paying for gemini twice. It would also leave samples learned from wrongly attributed words in Voice Profiles, which no API can remove today. Clip Context carries the review state (awaiting review, reviewed or skipped), so consumers can tell a held clip from a clip whose gemini step is simply still queued.

## Considered Options

- **Correct after gemini, then re-run it once on review** (the original plan in ADR-0003): no clip is ever held. But every corrected clip pays for gemini twice, consumers see a summary built from the wrong transcript until the re-run, and Voice Profiles learn from wrongly attributed words.
- **Hold only clips uploaded by SteamReplay, behind an upload flag**: web uploads and folder scans would run as they do today, and an older SteamReplay without a review queue couldn't leave clips held that nobody can see. Rejected so that Clip Context means the same thing for every clip.
- **Release unreviewed clips after a timeout**: the pipeline would never stall, but clips would slip through unreviewed without anyone noticing.

## Consequences

- Every new clip needs a person: someone to review it, or an admin to skip it. Every clip can be reviewed in Fireshare's web editor and, since spec #192, in SteamReplay, whoever uploaded it and from where.
- Reviewers may get the uncut original of a trimmed clip, by API token only, because the Transcript covers the whole recording. So they can see what the uploader trimmed away. Titles, trims, privacy and deletion still need edit rights.
- Some clips are released or set aside without a review:
  - A clip whose `scribe` produced an empty Transcript is released automatically and recorded as skipped.
  - A clip whose `scribe` failed is shown as "transcription failed", outside review, until an admin retries it.
- Clips that existed before the gate are never held after the fact. Marking one reviewed re-runs gemini once, only if its transcript changed since gemini last ran.
- An admin setting, on by default, turns the gate off. Turning it off releases every clip held at that moment.
