# Which detection improvements beat the shipped laughter model?

Research for issue #2 (map #1). Date: 2026-12-11.

## Answer in one paragraph

No swap of the audio encoder is supported by the evidence, and none is likely to pay off. Gains in AudioSet mAP did not carry over to our laughter task (mn40_as, 48.4 mAP, tied mn10_as, 47.1 mAP, at 7x the CPU cost; M14), and with 141 labels from one player the P@10 noise (about one moment per 10 per session) is larger than any encoder gap in the literature. The cheap, evidence-backed wins are elsewhere:

1. Reuse what the shipped model already computes (all 527 AudioSet outputs and its embedding) to cover the other highlight kinds, at zero extra CPU.
2. Use Steam markers as a free first-class signal.
3. Add cheap speech-side signals (VAD, transcript) that the "story/quotes" kind needs anyway.
4. Change what the detector is optimised for. When Claude judges candidates, **candidate recall at K matters more than P@10**, so use per-kind detectors and a union pool instead of learned fusion.
5. Only then, tiny probes on cached embeddings.

## What was already tried (repo, not re-researched)

From `git show e84784a:docs/specs/14-ml-moments.md` and `15-laughter.md`:
- PANNs CNN14, EfficientAT mn10/mn40, AST, CLAP zero-shot, wav2vec2 arousal and Demucs vocals all beat loudness (P@10 0.35).
- Laughter-only scores beat all-reaction scores. Demucs hurt.
- Logistic-regression fusion over 16 curves overfit (0.73). A rank average of two taggers tied the best (0.80 vs 0.82 PANNs, 0.77 mn10).
- Shipped: mn10_as laughter, app-path P@10 0.72.
- The labels were made for **laughter/voice reactions only**. Nothing measured so far says how any method does on hype/clutch, fails & chaos, or story/quotes.

## Ranked options

Gain is relative to M15 on the four highlight kinds. Evidence grades: **A** = measured on our data, **B** = primary-source paper/model card on a related task, **C** = plausible, unverified for us.

| # | Option | Expected gain | Cost (CPU / size / port / licence) | Evidence |
|---|---|---|---|---|
| 1 | **Steam markers as a signal** (game events, user markers) | High for hype/clutch where a game emits events; zero elsewhere | 0 CPU; the app already parses and shows markers | B (Steamworks docs), C (coverage per game) |
| 2 | **Other AudioSet classes from the same mn10 pass** (shout, scream, cheer, explosion, gunshot, crash) as per-kind curves | Medium for hype and chaos; none expected for laughter | 0 extra CPU (all 527 logits already computed); a few KB per hour cached | A for laughter (reaction classes added nothing), C for other kinds |
| 3 | **Cache the mn10 embedding (pre-classifier) per window** for later probes | Small now; enables 5 and 6 without recompute | about 1280 floats per second of audio (about 18 MB per audio hour as f32, half as fp16); needs a second ONNX output | C |
| 4 | **Speech-side signals**: Silero VAD (talk density, overlap proxies), transcript keywords | Medium for story/quotes; low-medium for hype | VAD: about 2 MB, ONNX, MIT per README. Transcript: owned by #3 | B (VAD), C (as highlight signal) |
| 5 | **Per-kind detectors + union candidate pool, Claude re-ranks**, instead of learned fusion | High for end-to-end quality; the metric becomes recall@K of the pool | 0 CPU; design only | A (fusion overfit), C (recall claim) |
| 6 | Logistic probe on frozen embeddings, leave-session-out | Small; risk of overfitting like M14 fusion | seconds to train; tiny weights | B (general), A (fusion warning) |
| 7 | Cheap visual signals: scene-cut / frame-difference bursts | Low-medium for fails & chaos; weak alone | needs a video decode pass; cost not measured | B (multi-view paper), C |
| 8 | CED-Tiny/Mini in place of mn10 | Within noise (+1.0 / +1.9 AudioSet mAP) | 5.5 / 9.6 M params; official ONNX export; GPL-3.0 (the repo is GPL-3 too); no CPU numbers | B (author README) |
| 9 | Rank-average mn10 + PANNs | +0.03 P@10 on our labels, noise | 3-4x CPU, +310 MB | A |
| 10 | Large SSL encoders (BEATs, EAT, Dasheng) | Unknown; AudioSet mAP 48.6-50.6 vs 47.1 | 85-309 M params, no official ONNX, tract support unverified, likely several times the CPU | B / C |
| 11 | Whisper-AT tagger head on the ASR encoder | Free tagging if #3 picks a Whisper model; quality unverified | under 1 % extra compute over ASR (paper) | B (paper), C (our task) |
| 12 | Emotion models (emotion2vec+, SenseVoice) | Low: the arousal model already lost (0.67) at 44 s/h | 90-300 M params; SenseVoice release lacks German | B |

### Notes per option

**1. Steam markers.** The Steam Timeline lets games call `AddTimelineEvent` with an icon (`steam_achievement`, `steam_death`, `steam_marker`, `steam_crown`; 46 default icons), a start offset and duration, and a clip priority (`Standard` vs `Featured`). Sources: [Steamworks Timeline](https://partner.steamgames.com/doc/features/timeline), [ISteamTimeline](https://partner.steamgames.com/doc/api/ISteamTimeline).
- Games need no integration for recording to work, so **coverage is per game and unknown**. Count it over the group's own library.
- The docs do not say how user-added markers are stored or exposed. The app already reads Steam's markers; check which fields it keeps (icon, priority, duration).
- Use markers as candidate sources and as Claude-visible context (title, icon, description), not as a score to fuse.

**2. More AudioSet classes, free.** mn10_as outputs all 527 classes in the pass we already run. M14 only tested the reaction classes against laughter-focused labels, so "shout/scream/cheer add nothing" is a statement about funny moments, not about hype.
- Candidate classes: Screaming, Shout, Cheering, Whoop (hype); Explosion, Gunshot, Crash, Thump, Glass (chaos).
- Games are full of such sound effects, so game audio may dominate these classes. They need labels or Claude judgement to show whether they help.
- Unverified: per-class AP of these classes for mn10. It is not on the model card and I found no primary source.

**3. Cache embeddings.** The [EfficientAT README](https://github.com/fschmid56/EfficientAT) presents the models as general-purpose representation extractors, with a separate HEAR evaluation repo (numbers not checked). Exporting the pooled pre-classifier tensor as a second ONNX output is a small change to `experiments/moments/export_onnx.py` and the tract model, but the parity fixtures would need re-recording. This is an enabler, not a gain by itself.

**4. Speech-side.** [Silero VAD](https://github.com/snakers4/silero-vad): JIT model about 2 MB, claims 6000+ training languages, ONNX CPU, "under 1 ms per 30 ms chunk on one thread".
- Its README says MIT but its badge says CC BY-NC 4.0. **Check the LICENSE file before shipping.**
- M14 already used it inside the arousal pipeline.
- Derived features: talk density, silence-then-burst. Speaker turns are not available without diarisation (not researched).
- Keywords and quotes come from the transcript (#3). Whisper often does not write out laughter, so a transcript cannot replace the tagger for funny moments (unverified for German; test on our recordings).

**5. Union pool, not fusion.** M14 found learned fusion unstable across 3 sessions. A design that fits no weights:
- One detector per kind (laughter curve, shout/cheer curve, impact/chaos curve, marker events, speech-density spikes). Take each kind's top-K regions and merge them into a pool, as M14 already did for labelling (TREC-style pooling).
- Claude judges the pool from transcript, frames, scores and markers.
- Success metric: **recall of good moments in the pool at fixed K**, plus a pool-size cap for tokens.

Literature is thin and from a different setting. [Deep Unsupervised Multi-View Detection of Video Game Stream Highlights](https://arxiv.org/abs/1807.09715) reports (abstract only; the full text was not machine-readable here) that combining game footage with the streamer's face and speech gives promising results, and [Yahoo Esports](https://arxiv.org/pdf/1611.08780) frames commentator audio as a useful untapped signal. Both are streamer/esports settings, not voice chat with friends.

**6. Probes.** The probe literature I found is on neighbouring tasks:
- [few-shot probes on music embeddings](https://arxiv.org/pdf/2409.07730),
- [frozen BEATs/PaSST on ESC-50](https://arxiv.org/html/2312.14005v1),
- [a 2025 paper arguing that pooling hurts multi-label probing, with a prototype probe](https://arxiv.org/pdf/2509.24901v3).

None is few-shot sound-event detection in noisy mixed audio, so the expected gain is unverified. With 141 labels from one player, a probe on a 1280-d embedding must be heavily regularised and evaluated leave-one-session-out. Best use: calibration (per-game threshold or gain), not new capability.

**7. Visual.** [PySceneDetect](https://github.com/Breakthrough/PySceneDetect) (BSD-3, Python/OpenCV) has Content, Adaptive and Threshold detectors; the page gives no speed numbers. In a Rust/Tauri app the portable route is an ffmpeg pass over a downscaled stream; cost per hour not measured. In the multi-view paper the game-footage view alone was the worst predictor (secondary summary; unverified). Treat vision as Claude-visible context (frames) and a weak chaos cue. HUD/kill-feed OCR is per-game and out of budget.

**8. CED.** [CED](https://github.com/richermans/ced) (Xiaomi, ICASSP 2024), AS-2M mAP: Tiny 5.5 M params 48.1; Mini 9.6 M 49.0; Small 22 M 49.6; Base 86 M 50.0.
- Input is 16 kHz, 64 mel. A Kaldi-style feature script is provided, and the README ships an ONNX export.
- README: Tiny "should be faster than MobileNets on a single x86 CPU", with no numbers. Window length is not documented.
- For comparison, EfficientAT: mn10_as 47.1 mAP at 4.88 M params, mn40_as 48.4 at 68 M.
- The M14 mn40 result (no gain on laughter) is the best local evidence that these gaps do not matter. A CED trial would cost one export plus one front-end, and only makes sense if mn10 is shown to miss laughs that CED finds.

**9. PANNs ensemble.** Measured in M14: 0.80 vs 0.77 mean P@10, within noise.

**10. Large SSL encoders.**
- [BEATs](https://arxiv.org/abs/2212.09058): 50.6 mAP on AS-2M (abstract). Checkpoint licence not stated on the page I read.
- [EAT](https://github.com/cwx-worst-one/EAT): base 88 M / large 309 M, 48.6-49.5 mAP, MIT, HF weights, no ONNX documented.
- [Dasheng](https://huggingface.co/mispeech/dasheng-base): base 85.4 M, Apache-2.0, 768-d, no ONNX documented. The paper ([arXiv 2406.06992](https://arxiv.org/abs/2406.06992)) reports its own HEAR gains, including emotion.
- Whether tract runs these ViTs well is unverified: the [tract README](https://github.com/sonos/tract) claims LLM and diffusion support but gives no operator list.
- The 80 M-param CNN PANNs took 168 s per audio hour on CPU in M14, so a ViT of this size is likely several times the 74 s of mn10 (not measured).
- Not recommended to ship. To learn the ceiling, run them offline in `experiments/moments/` on the existing labels.

**11. Whisper-AT.** [Whisper-AT](https://arxiv.org/abs/2307.03183) (Interspeech 2023) trains a small tagger on frozen Whisper features, under 1 % extra compute, 527 AudioSet classes in the same pass as ASR. If #3 picks a Whisper model for German, this gives tagging for free; but the shipped tagger already costs only 74 s per hour, so the gain is simplicity, not accuracy. Its mAP was not in the abstract and was not read.

**12. Emotion.** [emotion2vec](https://github.com/ddlBoJack/emotion2vec): MIT, about 90 M base / 300 M large, claims German among other languages, no ONNX noted. [SenseVoice](https://github.com/FunAudioLLM/SenseVoice) emits `laughter`/`applause` event tags, but the released checkpoint lists Mandarin, Cantonese, English, Japanese and Korean (no German), and the weights have a separate FunASR licence. M14's wav2vec2 arousal run (0.67 P@10, 44 s/h on GPU) argues against this family for ranking.

## Labels with minimal manual work

- **The existing 141 labels** remain the only ground truth that someone heard. Claude cannot hear. Keep them as a laughter regression suite.
- **Claude as labeller** works from transcripts, frames, scores and markers. It cannot verify laughter itself, so it suits story/quotes and marker-backed hype, and is weak for funny. Related work either refines text labels ([AudioSet-R](https://arxiv.org/html/2508.15429v1)) or needs an audio-input model (MELT, GPT-4o audio annotation; search snippet only), so it does not transfer directly. Unverified for us: how well Claude's judgements agree with the user's ratings. That is what the judge experiment on the map should measure.
- **Marker-derived pseudo-labels:** a moment within N seconds after a Featured marker or achievement is a likely good one. Free, but biased toward games that emit markers.
- **Active learning:** show only pool candidates on which the detectors disagree. No primary source found for this task; a design suggestion only.

## Recommendation for the map

1. Build per-kind candidate curves from the existing mn10 pass (option 2), plus markers (1) and VAD/transcript speech density (4). Output a union pool with scores and kinds, and keep laughter ranking as is.
2. Cache the mn10 embedding and the 527 logits (3) so later experiments need no recompute.
3. Measure candidate recall@K of the pool against Claude-judged and user-rated sets before touching the encoder. Revisit CED (8) only if mn10 is shown to miss laughs, using the 3 sessions plus teammates' recordings.
4. Do not ship large SSL encoders or learned fusion.

## Unverified / gaps

- Per-class AP for laughter, shout and explosion on mn10, CED and BEATs on game audio (not in the sources read).
- CED CPU speed under tract, and its window length.
- tract speed with ViT encoders (BEATs, EAT, Dasheng).
- Steam marker coverage per game, and what user markers look like on disk beyond what the app parses.
- The multi-view highlight paper's full text was not readable; only its abstract was used.
- Probe and LLM-label literature covers neighbouring tasks only.
- Silero VAD licence (README says MIT, badge says CC BY-NC 4.0).
- BEATs checkpoint licence and parameter count (not on the pages read).
