# What data gives Claude the best context to suggest moments?

Research for issue #15 (map #1). Date: 2026-12-12. Feeds the skill grilling (#13).

Builds on `research/detection-improvements` (markers, AudioSet classes, union pool), `research/claude-code-interface` (CLI + skill) and `research/german-transcription`, and on the judge experiment (`experiments/moments/judge-results.md`) and ASR comparison (`asr-results.md`). It does not repeat them.

## Answer in one paragraph

Give Claude the whole recording as one chronological text stream, in pages of about 30 minutes: the transcript (regrouped from Parakeet's word times into lines at speech pauses) with the audio signals written into the same stream as event lines, so a laugh score sits right next to the words it belongs to. Put a coarse one-line-per-minute overview on top, so Claude knows where the busy and quiet stretches are before it reads. Markers, loudness spikes and long speech gaps are more event lines in the same stream. Signals are shown as percentile within the recording plus the raw probability, because raw AudioSet probabilities are tiny on our footage (the shout and cheer classes never rise above 0.04 in 5 h). The whole thing costs about 9k tokens per audio hour for the transcript (range 6.6k to 15.5k) and about 2 to 4k for signals and overview, so roughly 12 to 14k tokens per audio hour on average: the same as the 16k per hour of the judge's pool dossiers, but with every moment visible and not only a pre-picked pool. This favours recall: Claude sees everything and nothing depends on a detector's cut-off. Frames are a drill-down, not part of the default context: a contact sheet of 6 to 8 small tiles costs 0.7k to 2k tokens, but one frame every 30 s over a whole hour would cost 25k to 36k, more than all the text. Speaker diarization, Fireshare taste and extra AudioSet classes are second-wave. Earlier approved and ignored suggestions are free and must be in the context anyway (so Claude does not repeat itself). Nothing here was tested with Claude on real suggestions; the first dev runs, judged by eye, are the test.

## Ranked sources

Value is for the four highlight kinds (funny, hype, fail, story). Evidence: A = measured on our data, B = primary source on a related task, C = plausible, unverified. Token figures are per audio hour.

| # | Source | Tells Claude | Get it | Cost | Windows | Evidence |
|---|---|---|---|---|---|---|
| 1 | **Whole transcript, word-timed, regrouped into lines** | story (quotes, callouts), context for everything; what was said around a laugh | Planned in core (ADR 0001): Parakeet int8 via `ort`. Regroup words at pauses > 2 s | ≈45 s CPU (8 threads); **6.6k to 15.5k tokens, mean ≈9k**; 13 to 30k chars; 640 MB model | Yes (speed not yet measured on Windows) | A |
| 2 | **Laughter curve** (mn10 `Laughter`, `Chuckle`, `Snicker`, `Giggle`, `Belly laugh`) | funny; the only signal for laughs, which ASR drops | In the app already | 0 extra; ~0.1k tokens per event line | Yes | A (judge: transcript alone fails, κ 0.46 to 0.20) |
| 3 | **Overview timeline** (1 line per minute: laugh, shout, crash, talk density) | where to look; quiet vs busy stretches | Cheap from passes 1 and 2 | ≈1k tokens | Yes | C (size measured, usefulness not) |
| 4 | **Steam markers** (user markers, achievements) | user marker = a person said "good" | In the app (`steam/timeline.rs`) | ≈0 | Yes | A for coverage (≈0.7 user markers/h on some nights, 0 on most; #11) |
| 5 | **Loudness spikes** (today's detector) | hype and chaos, crude; P@10 0.35 | In the app | ≈0 | Yes | A |
| 6 | **Speech gaps and talk density** (from word times) | quiet-then-burst; dead air; a monologue | Free from #1 | ≈0 | Yes | C |
| 7 | **Shout / scream / cheer, explosion / crash curves** (same pass) | hype, fail | Same mn10 pass, already computed | 0 CPU; ~0.1k per event line | Yes | A that they are weak here (see below); C that they help |
| 8 | **Prior suggestions and highlights of this recording** | what is decided; the team's taste, a little | In the app's store (suggestion/highlight JSON) | ~40 tokens each | Yes | C |
| 9 | **Frames, on demand** (contact sheet around a time) | fail and hype that make no sound; what the game is doing | New code (chunk-granular today) | 0.7k to 2k tokens per sheet; ≈0.5 s ffmpeg per 33 s of 4K HEVC | Yes (ffmpeg shipped) | A for cost, C for value |
| 10 | **Reaction-noise classes** (`Groan`, `Cough`, `Throat clearing`, `Wail, moan`, `Hiccup`) | funny / fail reactions next to a laugh | Same pass | 0 | Yes | A, weak (circular, see below) |
| 11 | **Speaker diarization** | who talks, who laughs, one-person monologues | New: sherpa-onnx + pyannote segmentation | RTF 0.11 to 0.30 per thread on clean audio (about 7 to 18 CPU-min per hour); unmeasured on game mix | Yes (library supports it) | B, C |
| 12 | **Team's Fireshare clips as taste** | what the team keeps | New: the client only uploads and checks existence; listing is not implemented | Matching a clip back to its recording is hard | Yes | C |
| 13 | **Whole-recording frame sampling** | everything visual | New | 25k to 36k tokens per hour at 1 frame per 30 s | Yes | A for cost; not recommended |

Rows 1 to 8 are the first version. Rows 9 and 10 come with it (9 as a CLI operation Claude calls). Rows 11 to 13 wait.

## Findings by source

### Transcript (A, measured on `out/*/transcript.parakeet-int8.json`, 5.0 h)

- **Segment times are unusable.** Parakeet's `segments` run 114 s, 320 s and 599 s (the maximum per session), with silent gaps inside them, so the `start` of a segment is not when its words were said. Use the word times, and regroup into lines at pauses over 2 s (or 30 s). That gives 134 to 255 lines per audio hour of about 115 characters, each with an `m:ss` stamp.
- **Use word start times, not ends.** Word ends swallow gaps (`Höhe.` runs 9.55 to 14.53 s).
- **Size:** 2,071 to 4,826 words per audio hour by session (mean 2,798), 13.1k to 29.6k characters per hour (mean 17.5k). The talkiest session is 2.3 times the quietest.
- **Tokens:** measured with `claude -p` (Haiku 5.5, difference to an empty prompt, so Claude Code's own overhead is subtracted): the 1.03 h session, 30.6k characters, 4,987 words, costs **15.9k input tokens** (1.9 characters and 3.2 tokens per word; German with names and loanwords tokenises badly). That gives about 15.5k tokens per hour for the chattiest session, 9k for the mean and 6.6k for the quietest. Other models may tokenise differently; this is one measurement.
- **Gaps:** speech pauses over 10 s occur 20 to 32 times per hour and over 30 s occur 3 to 12 times per hour. A gap is information (dead air, a fight, a loading screen) and costs a line.
- **Crosstalk:** Parakeet drops about 19 % of words (#12). That hurts exactly where a funny moment is (people talking over each other). Another reason Claude needs the laughter score and not only the words. Quotes may be incomplete; tell Claude so in the prompt.
- **Whole vs excerpts.** Excerpts (±10 s around detector regions, as in the judge) use less (16k tokens per hour included the 30-per-hour pool's scores and all repeated overlaps), but they decide in advance where Claude may look. Whole-transcript costs about the same, and a moment with no signal (a quote, a story, a quiet fail) can still be found. This is the main lever for recall.
- **Window fit.** Opus 5.5 and Sonnet 5.5 have a 1M-token window ([context windows](https://platform.claude.com/docs/en/build-with-claude/context-windows)), so even a 4 h night (≈50k tokens) fits. But the same page warns that accuracy and recall degrade as context grows ("context rot"), and Claude Code's Read tool limits a file to 25,000 tokens by default ([common workflows](https://code.claude.com/docs/en/common-workflows)). So page the output: 30 minutes per page (3k to 8k tokens). The 25k limit is for files read; whether the same limit applies to a Bash command's stdout was not verified. Paging is cheap insurance for both.

### AudioSet curves (A, all 527 classes, 5.0 h, `effat_all.npz`, 1 row per second)

- **Raw probabilities are tiny.** Over the 3 sessions: Laughter max 0.35, `Chuckle` 0.33, Screaming 0.04, Shout 0.01, Cheering 0.00, Applause 0.01, Explosion 0.10, Gunshot 0.32, `Smash, crash` 0.22. The hype curve's best peak was 0.04. A raw threshold would never fire; the **percentile within the recording** (as `judge.py` does) is the usable scale. But a percentile always says "top 1 %" for some second, even in a recording where nothing happened, so show both numbers and tell Claude that percentile is relative.
- **Speech and Music are not events.** `Speech` is above 0.3 for 2,287 s per hour (64 %); `Music` for 1,974 s per hour (55 %). Do not offer them as peaks. Music (game music) is anticorrelated with good moments on the labels (AUC 0.20; `Video game music` 0.26): loud music means a menu or cutscene. A music drop or change is a possible scene-change cue (C).
- **Silence** never exceeds 0.27 (74 s per hour above 0.1). Use transcript gaps and loudness for silence, not the class.
- **Which of the 527 classes separate the human labels?** On the 119 good-or-bad labels (50 good) I took each class's maximum over the labelled span and computed AUC (good vs bad), keeping classes with a max above 0.05: the laughter family 0.88 to 0.91 (`Laughter`, `Chuckle`, `Snicker`, `Giggle`, `Belly laugh`), then `Groan`, `Wail, moan`, `Cough`, `Throat clearing` 0.91, `Hiccup`, `Sneeze`, `Burping` 0.86, `Slap, smack` 0.85, `Speech` 0.81, `Conversation` 0.83. **Caveat:** the labelled candidates were proposed by laughter and loudness detectors and labelled for laughter by one person, so this is circular and small (n=119); the reaction noises probably co-occur with laughs and add no information beyond the laugh score. It says nothing about hype or fail, for which we have no human labels.
- **Hype and fail classes in our sessions.** The three sessions are Make Way, Palworld and a second Palworld night. None has real gunfire or explosions (Explosion max 0.10), and group shouting never lit the Shout/Scream/Cheer classes. So the per-kind curves from #10 are probably near-empty on this footage; their percentiles will still produce a "top" list. Keep them (they are free) but do not expect them to carry hype. Other games may differ. Hype in voice chat is probably better seen through loudness, talk density and exclamations in the transcript.
- **Presentation (all three tried on paper, sizes measured):**
  - *Event lines in the stream* (recommended): one line where a class group is in the top 1 % of 10-s bins; 41 to 94 events per recording (≈40 to 50 per hour), about 20 to 25 characters each (≈0.5k tokens per hour). Cheap and sits next to the words.
  - *Coarse timeline* (overview): one row per minute, 6 digits per class group (laugh, shout/scream/cheer, crash/gunshot, talk), digit 0 to 9 = percentile band. About 2.0k characters per hour (**≈0.94k tokens** measured on the 1.03 h session). Good for orientation, bad for precision. Claude reads digit strings less reliably than words (C); the stream carries the precise values.
  - *Per-region scores* (judge-style dossier): what we measured in the judge; the pre-selection is what limits recall. Use only when Claude asks about a specific time.

### Markers and game metadata (A for coverage)

Markers are sparse: 8 user markers and 4 achievements in about 11 h, none from game events, and the recordings on this machine now (Slay the Spire 2, a non-Steam shortcut) have empty timelines (checked: 7 timeline files, 5 with no entries). So they are cheap context, not a source of coverage (#11). Write them as lines in the stream with their type and, for achievements, the internal name. A user marker comes after the moment, so tell Claude to look before it. The game's name and Steam app ID cost nothing and let Claude apply what it knows about the game (a Palworld capture or a boss kill). Games' own Timeline events would be high value ([Steamworks Timeline](https://partner.steamgames.com/doc/features/timeline)) but none of our games emit them.

### Loudness (A)

Today's spike detector (P@10 0.35 against 0.72 for laughter in the app path) is a weak ranker but a decent hype and chaos cue. As event lines it costs almost nothing; label them as loudness, with excess dB over the local level (`peakExcessDb` is already computed).

### Frames (A for cost; value C)

- **Token formula.** Each 28×28 patch is one token, so an image costs `⌈w/28⌉ × ⌈h/28⌉` visual tokens. Models 4.7 and later (so Opus 5.5 and Sonnet 5.5) take up to 2,576 px on the long edge and 4,784 tokens; older ones 1,568 px and 1,568 tokens ([Vision](https://platform.claude.com/docs/en/build-with-claude/vision)). Small images are not resized, so **we choose the cost by downscaling in ffmpeg**.
- **Our footage.** Real recordings on this machine are 3840×1412 HEVC (an ultrawide) and the recordings are up to 7 GB each. Passed raw, a full frame would cost about 3.1k tokens (2576×947). Computed from the formula:

  | Image | Tokens |
  |---|---|
  | one frame 640×235 (our ultrawide) | 207 |
  | one frame 640×360 (16:9) | 299 |
  | one frame 1024×376 | 518 |
  | contact sheet 3×2 of 480-px tiles (1440×352) | 676 |
  | contact sheet 4×3 of 480×270 tiles (1920×810) | 2,001 |

  At 480 px wide, on one real frame from Slay the Spire 2, UI text was still readable.
- **Extraction cost** (measured on one real 4K HEVC recording, 33 s of chunks): one frame every 5 s at 640 px took 0.5 s wall time (2.5 CPU s, mostly the decode of every 4K frame, about 0.08 CPU s per video second). The decode cost is why single frames at chosen times should seek to the right chunk and not scan the whole recording.
- **Limits.** Up to 600 images per request on the API for 1M-window models, with a stricter per-image dimension limit above 20 images (3,000 px). Not binding for contact sheets. Claude Code reads an image from a path; I read the Claude Code docs page and it describes paths, drag-and-drop and paste, but not a size limit or token count for Read on images, so the per-image cost inside Claude Code is unverified (the API formula should apply).
- **Value.** Fail and hype often make no sound the audio model understands, and the transcript can't show a wipe or a clutch. Frames are the only source of what the game did. But they cost most when used blindly: a frame every 30 s is 120 frames per hour, 25k to 36k tokens, 2 to 4 times the text. Nothing in our data tests whether frames change suggestions (the videos of the labelled sessions are gone).
- **Recommendation.** Frames on demand only. Claude asks for a sheet (e.g. `frames --at 12:34 --span 30 --tiles 6`) when the text and signals leave a moment ambiguous, or a signal has no explanation. One sheet per ambiguous moment, plus a visual check before suggesting a "fail". Each image stays in the context for the rest of the session, so many sheets bloat it; a subagent per page could keep the main context small (C).

### Speaker diarization (B, C)

- **Value.** Gives anonymous labels (SPEAKER_0 to 3), not names: the mapping to people has to come from the transcript (names said aloud) or from a one-time user step. Helps with "one person laughs while another fails", turn-taking and monologues. A laugh score already covers most of "funny"; diarization adds who, which a suggestion title can use. Low for recall.
- **How.** [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) lists speaker diarization, Windows (x64, x86, arm64) and a Rust API. Segmentation: `sherpa-onnx-pyannote-segmentation-3-0` (converted from [pyannote/segmentation-3.0](https://huggingface.co/pyannote/segmentation-3.0), MIT, gated on Hugging Face, 10 s of 16 kHz mono, handles overlap through a 7-class powerset); 5.7 MB, int8 1.5 MB. Embedding: 3D-Speaker eres2net or NeMo titanet_small. The other model there, `reverb-diarization-v1`, is non-commercial: avoid. I could not read the licence of sherpa's converted tarball (it contains a LICENSE file).
- **Speed.** The sherpa docs list RTF 0.110 to 0.297 for the pyannote model with one thread on one 57 s clean file with 4 speakers, CPU unnamed ([models page](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)). That would be about 7 to 18 CPU-minutes per audio hour on one thread. Not measured on our audio. No accuracy figure for a mixed game and voice track with overlap and German; I found none. So: feasible in Rust on CPU, quality unknown, effort moderate (a second model plus clustering). Not in version one.

### The team's taste as examples (C)

- **Prior suggestions and highlights** (row 8): the CLI must return them anyway so Claude does not suggest the same range twice (an ignored suggestion stays on record, glossary). Give approved ones with their kind, title and reason as short lines. Cost about 40 tokens each. This is the cheapest taste signal and it accumulates with use. Write ignored ones as "already decided, don't repeat" and not as negative examples: ignoring is cheap and may mean "not now", and treating it as a strong "no" would push Claude away from recall (C).
- **Fireshare clips:** what the team chose to upload. The app's client (`src-tauri/src/fireshare/client.rs`) has `new`, `check`, `revoke`, `options`, `exists` and `upload`; there is no listing call, so this needs new API work I did not research. Matching a clip back to a recording and time is another hard step. The clips also lack a "why". Defer.
- **The 141 existing labels:** one labeller, laughter-oriented, 3 sessions. At most a handful of good examples in the skill text (transcript lines and scores of a moment people liked), but they would pull Claude to laughter only. Optional.

### Other ideas

- **Speech density and gaps** (row 6): free from the transcript, adds quiet-then-burst cues. #10 dropped speech detectors; here they are only text in the stream.
- **Scene-cut or frame-difference bursts:** needs a decode pass over the recording. A 4K HEVC decode costs about 270 CPU-s per hour (0.08 CPU-s per video-second, measured above), so cheap enough, but it is new code with weak value alone. Skip.
- **Embedding-based similarity to approved highlights** ("more like this"): needs cached embeddings (#10 option 3). Later, once there are approved highlights.
- **Game knowledge from Claude itself:** with the game name Claude knows boss names, item names and jargon. Free.
- **Whisper-AT / emotion models:** not worth it, see #2.

## Presentation: stream, regions or both

| Option | Recall | Tokens | Verdict |
|---|---|---|---|
| A. Detector-picked regions as dossiers (the judge's shape) | Limited by the detector's top-K; a quote or a silent fail is never shown | 16k per hour at 30 regions per hour; grows with K | Fine as drill-down for one time, not as the main view |
| B. One chronological stream: transcript plus signal events plus markers, with a one-minute overview on top | Everything is visible; signals are hints, not gates | ≈12 to 14k per hour (9k transcript, 2 to 4k signals, 1k overview) | **Recommended** |
| C. Overview first, then drill-down on Claude's picks | Good if the overview is good; otherwise recall is lost at step one | Overview 1k, plus pages Claude asks for | A weaker B: the overview here only orients, and Claude reads all pages anyway |

The difference from the judge's dossiers is in who decides where to look. The ±10 s transcript window in a dossier hides what happened before and after, and the pool had a cap. In B Claude reads the speech it needs, sees every signal event with its percentile, and decides. The risk is attention: 50k tokens of text for a 4 h night read once. Paging by 30 minutes and asking for a list per page keeps each pass short. B costs more at the very low end (a nearly silent recording) and less than A when the pool would otherwise be large.

## Recommended context shape (version one)

`steamreplay-cli` returns, for one recording, in this order:

1. **Header (≈100 tokens).** Game name and app ID, duration, recording date, number of already-decided suggestions and highlights, markers count. A short legend: how to read `p99`, lines, the signal names.
2. **Decided ranges (≈40 tokens each).** Approved (kind, title, reason, range) and ignored (range, kind), so Claude does not repeat them.
3. **Overview (≈1k tokens per hour).** One row per minute: `12:00  laugh 000300  shout 000000  crash 010000  talk 568743`, digits 0 to 9 = percentile band within the recording (9 = top 5 %). Flags for dead air over 30 s.
4. **Pages of the stream, 30 minutes each (3k to 8k tokens).** Merged by time:
   - transcript lines: `[12:34] text` (regrouped from word times at pauses over 2 s; start time of the first word),
   - signal event lines: `[12:35] ~laughter p99.8 (0.29)`, `~shout/cheer p98.2 (0.01)`, `~crash p99.9 (0.18)`, `~loudness +14 dB`, with the second they peak in,
   - markers: `[12:31] MARKER user` or `ACHIEVEMENT Pal_Achievement_21`,
   - gaps: `[12:50] (no speech 34 s)`.
   An event line appears when a class group is in the top 1 % of 10-s bins (≈45 per hour) or above a small absolute floor, never when it is only a high percentile of silence.
5. **Drill-down operations Claude calls on demand:** `frames --at <t> --span <s>` (a contact sheet; 0.7k to 2k tokens, ≈0.5 s), `scores --from --to` (per-second curve for the 12 classes of interest, for a disputed moment), `suggest` (save a suggestion).

**Budget per audio hour:** transcript 9k (6.6k to 15.5k), events 0.5k, overview 1k, header and decided ranges 0.2k to 1k: **≈11k to 13k on average, 17k to 19k in the chattiest session**. Output: a suggestion is about 60 tokens (range, kind, title, reason, confidence); 40 suggestions per hour would be 2.4k. Frames: about 0 to 10 sheets per hour (0 to 20k tokens), asked for by Claude. For cost, the judge measured $0.20 per audio hour for Opus (≈16k input and 3.5k output tokens per hour) and $0.10 for Sonnet; this context is the same order. The stream is the same on every page request, so prompt caching helps: on Opus 5.5 and Sonnet 5.5 a cache read costs 0.05 of the base input price, a 5-minute write 1.25 ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)). Whether Claude Code caches a skill-driven session this way by default I did not check.

## Pushing Claude toward recall

All C (nothing run); each is cheap to try.

1. **State the cost asymmetry in the skill, plainly:** a person ignores a bad suggestion in one click; a missed moment is gone; so suggest when in doubt. Do not set a quota or a count per hour (#10).
2. **Counter Claude's known conservatism.** In the judge, Opus called 22 of 50 human "good" moments "meh" and almost never "good" wrongly (2 of 69); Sonnet was less strict, Haiku called most things good ([judge results](../experiments/moments/judge-results.md)). So the prompt must say that "meh" counts: suggest mild moments too, with a lower confidence. A cheaper model for a liberal first pass and the strong model to merge and tidy is an option (C).
3. **Ask for a confidence field** (`low`, `medium`, `high`) so that liberal output does not turn into noise: the app sorts and filters by it, and a person can see the low ones when they want to. Recall is kept; precision is the app's job.
4. **Walk the pages in order and list everything before moving on.** "For each page, list every moment you would keep, then go to the next page." This also prevents the model from skipping the middle of a long night.
5. **Make signals accountable, not decisive.** Every marker and every event line at p99 or higher must end up as a suggestion or as a one-line "dismissed: reason" in the output (not saved to the store). This forces a look without a quota. A laugh with no words around it is still a candidate (ASR drops laughter and crosstalk).
6. **Tell Claude what the machine gets wrong:** the transcript misses overlapping speech and laughter (about 19 % fewer words), percentiles are relative to the recording, the AudioSet shout and cheer classes are weak on our recordings, and a user marker comes after the moment.
7. **Suggest ranges with margin:** start a few seconds before the setup (a laugh follows its cause by 5 to 15 s; markers by about as much), end after the reaction. Cheap to trim in the app.
8. **Second pass for merge and dedupe**, so that "suggest many" does not mean ten overlapping suggestions for one scene: merge ranges within about 15 s of each other, keep the best kind and the most specific reason. Check against the decided ranges.
9. **Frames as a tie-breaker for silence:** "If a signal event has no explanation in the words, or a fail is suspected, ask for a sheet."
10. **Reruns are additive** (#8): a second run with the prompt "find what the earlier run missed" is cheap with a cached stream.

## Open questions for the skill grilling (#13)

- **Paged or whole?** Pages of 30 minutes (my default) vs one dump for short recordings. How does the skill reach the CLI's output (stdout in Bash vs a file Claude reads)? The 25k-token Read limit and the stdout limit of Bash must be checked in Claude Code itself.
- **Model and effort:** Opus (conservative, best κ) vs Sonnet vs Haiku-then-Opus. Decide by eye in the first runs.
- **Is an overview worth it** when Claude reads every page anyway? Cheap (1k), but unproven; drop it if the first runs show no difference.
- **Percentile threshold for event lines** (top 1 % of 10-s bins is a guess), and whether to show raw probabilities at all.
- **Subagent per page or one session?** Subagents keep images and long text out of the main context but lose cross-page memory (callbacks, running jokes). Callbacks suggest one session for text, subagents only for frames.
- **How many frames, when:** the contact-sheet size (tiles, width), and whether the skill asks for frames by rule (every fail) or by judgement.
- **Kind labels:** the stream and examples decide how Claude picks funny, hype, fail, story or other; the kind guess of the old detectors is dropped here.
- **Which taste examples to include**, and how many approved highlights before they are worth including (zero at first).
- **Several recordings of one night:** do the same moments recorded by teammates collide? (map: dedupe, not in this ticket.)
- **Diarization later?** Revisit if suggestions are titled wrongly ("who laughed") or a measured sherpa run on one session is cheap.
- **Whether to add a few-shot example** of a good suggestion JSON to the skill (format only, not taste).

## Measurements run (all on `experiments/moments/out/`, 3 sessions, 5.0 audio hours)

- Transcript size per session: 4,987 / 3,052 / 5,955 words; 29.6k / 17.3k / 13.1k characters per hour; 255 / 147 / 134 lines per hour; longest Parakeet segment 114 / 320 / 599 s.
- Token cost of the 1.03 h transcript (30,605 characters): **15,945 tokens**; overview timeline of the same session (2,065 characters): **938 tokens**. Method: three headless `claude -p --model haiku --tools ""` calls (an empty baseline, the transcript, the timeline), tokens summed from `usage` (input, cache creation, cache read) and differenced against the baseline. Haiku 5.5's tokenizer may differ from Opus 5.5 and Sonnet 5.5.
- Class statistics over 4.997 h of mn10 output; AUC of span-max per class on 119 good/bad human labels (50 good), plain rank AUC, no confidence intervals.
- Event-line counts: 48 / 41 / 94 events per recording (top 1 % of 10-s bins, 16 non-music classes), 1.0k / 1.0k / 2.8k characters.
- Frame extraction: one 33 s stretch of a 3840×1412 HEVC recording (Slay the Spire 2 night of 2026-12-11), 1 frame per 5 s scaled to 640 px: 0.5 s wall, 2.5 s CPU, 61 kB per JPEG. No footage was copied out of Steam's folder. A 3×2 contact-sheet command ran but only the first tile was filled (my test concatenation of two chunks apparently held one decodable still), so the sheet size is from the formula, not from a measured sheet.
- The Claude-side token numbers for images come from the Vision docs' formula, not from a call.

## Unverified

- Whether the suggested stream shape helps Claude find more moments than dossiers: not run (no Claude batches, by instruction). The judge showed only that transcripts alone fail.
- Whether frames help suggestions: no footage with labels exists.
- Token cost of images inside Claude Code's own Read tool, and whether Claude Code limits Bash stdout like Read.
- Tokenizer differences between models; Windows speed of Parakeet; diarization accuracy and speed on the real mixed track; the licence text of sherpa's converted pyannote model; the AudioSet ontology's licence (the page does not state one); a Fireshare API call to list clips.
- Whether the class AUCs mean anything outside laughter (the labels cover laughter only).
- Parakeet's crosstalk loss and its effect on stories and quotes.

## Sources

- Anthropic, Vision (image token formula, limits): https://platform.claude.com/docs/en/build-with-claude/vision
- Anthropic, Prompt caching (multipliers, minimum length, TTL): https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Anthropic, Context windows (1M for Opus 5.5 and Sonnet 5.5, context rot): https://platform.claude.com/docs/en/build-with-claude/context-windows
- Claude Code, Common workflows (images by path, 25,000-token default limit for file reads): https://code.claude.com/docs/en/common-workflows
- sherpa-onnx README (diarization, Windows, Rust API, Apache-2.0): https://github.com/k2-fsa/sherpa-onnx
- sherpa-onnx diarization models and RTF table: https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html
- pyannote/segmentation-3.0 model card (MIT, gated, 16 kHz, powerset overlap): https://huggingface.co/pyannote/segmentation-3.0
- AudioSet ontology (class names; no licence stated on the page): https://research.google.com/audioset/ontology/index.html
- Steamworks Timeline (cited by earlier research): https://partner.steamgames.com/doc/features/timeline
- Repo: `experiments/moments/judge-results.md`, `asr-results.md`, issues #6, #10, #11, #12, ADR 0001.
