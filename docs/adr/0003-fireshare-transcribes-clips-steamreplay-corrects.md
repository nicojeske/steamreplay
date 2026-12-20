# Fireshare transcribes clips; SteamReplay corrects them

A clip's Transcript, with its Speakers, is made by Fireshare after upload (ElevenLabs Scribe v3 with diarization, keyterms from Group Lore, Voice Profiles) and is owned by Fireshare. SteamReplay does not transcribe clips. It reads the Transcript and Speakers from Fireshare and writes corrections back. Correcting includes the text, naming Speakers, and moving words between Speakers, splitting them or merging them. Corrections can also be made in Fireshare's web UI. SteamReplay keeps no lasting copy. Fireshare keeps Scribe's original next to the correction, and a corrected Transcript survives Scribe re-runs.

This is not a reversal of ADR-0001. SteamReplay still transcribes whole recordings locally with Parakeet, for gather runs. That transcript has no Speakers, belongs to a different consumer, and is not corrected. Since spec #105 its lines can carry Speaker guesses from Fireshare (ADR-0006): a Person per line, guessed from the Voice Profiles. That changes neither rule: nobody corrects the Recording transcript or its guesses, and it still has no Speakers. Clips go the other way because diarization, Voice Profiles and the Lore keyterms exist only in Fireshare, and Fireshare's Clip Context is what Highlight Compilations read. With one owner, there are no two transcripts to reconcile.

## Considered Options

- **SteamReplay transcribes clips and sends the Transcript with the upload**: corrections could happen before upload. But SteamReplay would need its own diarization (a large port to Rust), and Fireshare would end up with a second Transcript competing with its own.
- **SteamReplay calls Scribe itself**: puts the provider key on every desktop and duplicates Fireshare's keyterm and Voice Profile work.

## Consequences

- Corrections land after upload, so the Transcript is not final at upload time. Downstream steps (Gemini, Voice Profile learning) re-run once a person marks the Transcript reviewed. For new clips, ADR-0004 replaces this: gemini waits for the review instead of running twice.
- Fireshare needs new storage and routes for corrections, and a credential that SteamReplay can use to write them. Research for the wayfinder map in #61 found that neither exists today.
