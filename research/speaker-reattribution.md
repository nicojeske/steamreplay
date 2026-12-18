# What reattributing words between Speakers does to Voice Profiles and re-run matching

Research for [#63](https://github.com/nicojeske/steamreplay/issues/63), part of map [#61](https://github.com/nicojeske/steamreplay/issues/61).

Source: the Fireshare fork at `~/projects/fireshare`, commit `82d55e5`, read only. Paths below are relative to `app/server/fireshare/` unless they start with `app/` or `migrations/`. Terms follow Fireshare's `GLOSSARY.md`: a **Speaker** is one voice in one clip's Transcript, the same person in two clips is two Speakers (`GLOSSARY.md:59-61`); a **Voice Profile** is learned only from Speakers a human confirmed and only suggests names (`GLOSSARY.md:63-65`).

## 1. How spans, embeddings, VoiceSamples and confirmed Persons hang together

### Data

- **Transcript.** Lives in the `scribe` step's `EnrichmentStep.output` JSON: `{language, speakers, turns, words, laughter}` (`enrichment/steps/scribe.py:83-113`, `enrichment/models.py:23`). Each word carries a `speaker` label (`scribe.py:99,104`). The raw Scribe reply is written to `<data>/enrichment/<video_id>/scribe.json` (`enrichment/runner.py:99`, `enrichment/storage.py:13-22`). Clip Context's transcript section reads `output` directly (`enrichment/context.py:15-27`).
- **Speaker** row (`speakers/__init__.py:21-33`, `migrations/versions/fork_008_speaker_voice_sample.py:18-31`): `video_id`, `label` (string, max 64, unique per clip), `embedding` (JSON, nullable), `spans` (JSON list of merged `(start, end)` word spans), `person_id` (nullable; the confirmed Person).
- **VoiceSample** row (`speakers/__init__.py:36-48`, `fork_008…py:32-46`): `person_id`, `embedding` (a copy of a vector), `source_speaker_id` (nullable; set to null when that Speaker is gone), `origin` `seed` or `confirmed`.
- **Voice Profile** is not stored. It is the normalised sum (centroid) of all of a Person's VoiceSamples, computed at read time (`speakers/service.py:25-34`). Every sample weighs the same, whatever amount of speech it came from.
- **Suggestions** are not stored either. `speaker_views` scores an unconfirmed Speaker's embedding against the centroids of the clip's candidate Persons (its person tags plus the Recorder, `persons/__init__.py:57-69`) and shows the best at cosine >= 0.35 (`service.py:13,37-47,59-80`).

### How a Speaker's pieces are made

1. **`scribe` step** normalises the reply, then calls `replace_speakers` with one entry per label, spans from `speaker_spans(words)` and `embedding: None` (`scribe.py:168-172`). `speaker_spans` groups words by `w['speaker']` and merges touching spans (`speakers/overlap.py:23-28`). So Speaker rows exist, without embeddings, as soon as the Transcript does (comment at `scribe.py:169-170`).
2. **`embed` step** (prerequisite `scribe`, `embed.py:105`) recomputes `speaker_spans` from the scribe step's stored output words (`embed.py:89`; the runner passes the done prerequisite's `output`, `runner.py:93-95`), runs ECAPA once per label over that label's spans each padded by 0.1 s (`embed.py:24,59-77`), and calls `replace_speakers` again with spans and embeddings (`embed.py:96-98`). A label whose audio is empty gets no embedding (`embed.py:72-73`).
3. **Confirming** a Speaker (`PUT /api/clips/<id>/speakers/<label>`, `speakers/routes.py:42-62`) calls `set_person`: delete every sample whose source is this Speaker, set `person_id`, and if the Speaker has an embedding add one `confirmed` VoiceSample holding a copy of it (`service.py:83-90`). Clearing (`person_id: null`) deletes the sample (`service.py:85-86`).
4. **Seed import** confirms Speakers from hand-labelled files by the same >= 50% overlap rule and adds a `seed` sample from the Speaker's embedding (`speakers/seed.py:42-85`).

So a confirmed Speaker contributes exactly one vector to its Person's Voice Profile: the embedding of all of that Speaker's speech in the clip at the time it was confirmed.

### What `replace_speakers` and the >= 50% rule do on a re-run

`replace_speakers(video_id, new)` (`service.py:93-132`) always rebuilds **all** Speakers of the clip:

- For each new label it calls `best_match(new_spans, old_spans_by_speaker_id, 0.5)` (`service.py:104-107`). `overlap_fraction(spans, other)` is the share of the **new** Speaker's duration that lies inside an old Speaker's spans (`overlap.py:49-53`); `best_match` takes the old Speaker covering the largest share, if >= 0.5, ties to the lowest id (`overlap.py:56-64`). Only an old Speaker that had a Person is remembered (`service.py:106`). Exactly 50% inherits; just below does not (`app/server/tests/test_speakers.py:209-216`).
- All old Speakers are deleted and all their samples detached (`source_speaker_id = None`) first (`service.py:109-115`). New rows get new ids (`service.py:117-123`).
- A new Speaker that matched inherits the old Person (`service.py:119-121`). The **first** new label (in `new`'s order) that matched a given old Speaker takes over that old Speaker's samples, by re-pointing `source_speaker_id` (`service.py:125-128`). The samples' `embedding` is not touched. Any further new label matching the same old Speaker, if it has an embedding, gets a fresh `confirmed` sample from its own new embedding (`service.py:129-131`).
- Samples of an old Speaker nobody inherited stay in the Person's Voice Profile with a null source (`service.py:98-99,112`; test `test_speakers.py:170-188` asserts they still drive suggestions on another clip).

`new`'s order comes from `speaker_spans`, which inserts labels in order of each label's first word (`overlap.py:25-28`, words are time-sorted at `scribe.py:108`).

A `scribe` re-run goes through `admin.rerun`, which resets the step and every transitive dependent, `embed` and `gemini` (`enrichment/admin.py:55-65,102-131`). The new scribe output overwrites the old (`runner.py:100`), and Speakers are rebuilt twice, once by `scribe` and once by `embed`.

## 2. After words move, or a Speaker is split or merged

Fireshare has no code path for any of this today. Nothing writes `scribe` output except the runner and `renormalise_scribe` (`runner.py:100`, `admin.py:134-152`), and the only Speaker edit is naming (`routes.py:42-62`). What follows is what the existing code does when its inputs change in these ways.

### Which embeddings go stale

A Speaker's embedding is one ECAPA vector over the union of that Speaker's spans (`embed.py:69-76`). Any change to which words belong to a label changes that label's audio, so after a correction the embedding of **every Speaker that gained or lost words** no longer matches its words. Speakers whose words are unchanged are unaffected in principle. How much the vector actually shifts for a small move is not measured anywhere in the code; unknown.

Neither the Speaker rows nor the `embed` step record which spans or which Transcript an embedding came from, beyond `Speaker.spans` itself (`speakers/__init__.py:28-29`). `is_stale` only compares provider, model and prompt version (`admin.py:20-26`), so a correction would not mark `embed` stale.

### Whether VoiceSamples learned from the old spans become wrong

Yes, in these ways, all following from `service.py:93-132` and `83-90`:

- **Samples keep their old vector.** A sample is a copy taken when the Speaker was confirmed (`service.py:88-89`). When a new Speaker inherits, the sample is re-pointed, not recomputed (`service.py:127-128`). If wrong words (another person's voice) were in the Speaker when it was confirmed, that contamination stays in the Person's Voice Profile after the words are moved and `embed` re-runs. This already holds for ordinary Scribe re-runs. Only re-confirming the Speaker (`set_person`, which deletes and re-adds from the current embedding, `service.py:85-89`) or deleting the clip or the Person removes it (`service.py:135-141`, `speakers/__init__.py:48`).
- **Moving words.** The losing Speaker's new spans are a subset of its old ones, so 100% inside, so it keeps its Person and its old sample. The gaining Speaker keeps its Person if >= 50% of its new duration is still its old speech.
- **Split** (some of A's words become a new Speaker A'): A' lies entirely inside old A, so A' **inherits A's Person** (`service.py:104-107`). Whichever of A and A' speaks first takes A's old sample; the other gets a fresh `confirmed` sample from its own embedding once `embed` has run (`service.py:125-131`). If the split was made because A' is a different person, the result is a wrong confirmation on A' and a sample of the other person's voice added to A's Person's Voice Profile, with no human confirming it.
- **Merge** (A and B become one Speaker): the merged Speaker inherits the Person of whichever old Speaker covers the larger share, if >= 50% (`overlap.py:56-64`); at an exact 50/50 tie, the lower old Speaker id wins. The other old Speaker's samples stay in its Person's profile with a null source (`service.py:112`). If A and B were confirmed as different Persons, one confirmation silently disappears; if the merge was because B was really A, B's wrong sample stays in B's Person's profile.
- **Orphaned samples.** Samples with a null source cannot be reached through any API: no route lists or deletes VoiceSamples (all writes are at `service.py:85,88,110-131,140` and `seed.py:81`).

### Can `embed` be re-run for single Speakers?

No, not through the step. `EmbedAdapter.run` always embeds every label in the scribe output and hands all of them to `replace_speakers`, which rebuilds every Speaker of the clip (`embed.py:88-101`, `service.py:93-132`). Re-running is per clip and per step only (`admin.rerun(step, video_ids)`, `admin.py:102-131`; route `enrichment/routes.py:34-41`; CLI `enrichment-rerun --clip`, `enrichment/cli.py:37-42`). Re-running `embed` resets nothing else: `gemini` depends only on `scribe` (`enrichment/steps/gemini.py:177`, `admin.py:55-65`). Re-running `scribe` resets `embed` and `gemini`.

The embedder interface itself takes any `{label: spans}` dict (`embed.py:3-5,69`), so embedding a subset of labels is possible at that level; nothing calls it that way today.

`embed` reads words from the **scribe step's `output`** (`embed.py:89`, `runner.py:93-95`). If a correction lives somewhere else, `embed` will keep embedding Scribe's original speaker assignment unless that read changes. The same is true for `gemini`, which reads the scribe output's words for its transcript lines (`gemini.py:97-105,167`), and for Clip Context (`context.py:20-27`).

## 3. Does a Speaker Scribe never produced fit the label scheme?

- **Server: yes.** A label is any string up to 64 characters, unique per clip (`speakers/__init__.py:23,27`). Labels are whatever `w['speaker']` holds (`overlap.py:27`); Scribe's own are `speaker_N`, or `speaker_unknown` for words without one (`scribe.py:38,99`). Nothing on the server parses a label. The set of labels Clip Context and the Speaker API show is `output['speakers']` of the scribe step (`routes.py:22-24`, `context.py:25`), which `normalise` derives from the words (`scribe.py:112`). A Speaker row with no entry there is not shown; a label there without a row shows as anonymous (`service.py:68-70`).
- **Web UI: partly.** The clip page names an anonymous Speaker by the trailing number of its label, `speaker_2` -> "Speaker 3", and falls back to the raw label when there is no trailing number (`app/client/src/components/enrichment/clipTranscript.js:81-87`). A new label in the `speaker_N` form, with an N Scribe did not use, displays like any other.
- **Not covered:** `speaker_unknown` is a catch-all that is still treated as one voice (embedded and confirmable like any label, `embed.py:89`, `overlap.py:23-28`). Words that belong to nobody, or to several people at once, have no representation other than a label. Whether moving words into or out of `speaker_unknown` needs special handling is not decided by the code.

## What this means for the map

- A correction that should drive Voice Profiles, `embed`, `gemini` and Clip Context has to be what those read. Today all four read `EnrichmentStep(scribe).output` (`embed.py:89`, `gemini.py:167`, `context.py:20`, `routes.py:22-24`). Keeping Scribe's original next to the correction therefore means either the correction takes `output`'s place for readers and the original moves elsewhere (the raw reply file already holds Scribe's reply, `storage.py:13-22`), or every reader changes to prefer the correction. `renormalise_scribe` overwrites `output` from the raw file (`admin.py:142-150`), and a `scribe` re-run overwrites it (`runner.py:100`); both would discard a correction stored there.
- Voice Profile learning after review means re-running `embed` for the clip (all Speakers, `embed.py:88-101`) and then refreshing the samples. `replace_speakers` alone does not refresh them: inherited samples keep their old vectors (`service.py:127-128`). A sample is only rebuilt by `set_person` (`service.py:83-90`).
- The >= 50% carry-over rule was built for Scribe re-runs. Applied to human splits and merges it auto-confirms a split-off Speaker as the old Person and adds an unconfirmed voice sample to that Person's profile (`service.py:104-107,129-131`), and on merge drops one Person silently. The correction model has to decide Person assignment for split and merged Speakers itself, rather than leave it to overlap matching.
- "Corrections survive re-runs" interacts with Speaker rows as well as the Transcript: a `scribe` re-run rebuilds all Speaker rows from Scribe's labels (`scribe.py:171-172`).
- Samples whose source Speaker is gone stay in Voice Profiles and cannot be removed per sample (`service.py:112`; no route).
- New Speakers from a split fit the existing label column and API as long as their labels follow `speaker_N` for the web UI's naming (`clipTranscript.js:81-87`).
