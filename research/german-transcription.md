# Which German speech transcription fits SteamReplay?

Research for wayfinder ticket #3 (map #1). Researched 2026-12-11. Every figure below is tagged with its source; anything I could not trace to a primary source is under **Unverified** and must not be treated as fact.

## Bottom line

- **No primary source benchmarks casual, overlapping, game-noisy German.** Every published German number is read speech (FLEURS, Common Voice, MLS, Tuda-De, CoVoST2). Real accuracy on our audio has to be measured on our own sessions. That is the biggest open item.
- **Dev-only path (Claude Code flow, Linux + NVIDIA):** run **faster-whisper** (MIT) with Silero VAD and `word_timestamps=True`. Model: **large-v3** (Apache-2.0) as the safe default, or the German fine-tune **primeline/whisper-large-v3-turbo-german** (Apache-2.0, better German WER than stock turbo) after CT2 conversion. Challenger: **Parakeet-TDT-0.6B-v3** via NeMo (CC-BY-4.0) for much higher speed and native word timestamps.
- **In-app path (Windows, CPU must work):** the most promising is **Parakeet-TDT-0.6B-v3 as ONNX** (int8) on ONNX Runtime, because the app already ships an ONNX model, and v3 has native word timestamps and German. Rust options: `parakeet-rs` (`ort`-based, MIT/Apache-2.0) or sherpa-onnx (Apache-2.0, Rust API and Silero VAD). Fallback: a **whisper.cpp sidecar** (or `whisper-rs`) with a quantized turbo/small model plus its built-in Silero VAD. `tract-onnx` is unproven for these models (see Unverified).
- **Laughter / non-speech tags:** neither Whisper nor Parakeet is documented to emit them. Keep laughter with the shipped M15 audio model. The only documented tagger is CrisperWhisper (`[laughter]`), but its weights are non-commercial research only.
- **Keyword spotting is not a clearly cheaper alternative** for free-form German markers like "clip that" (see below). Running full ASR only on VAD-detected speech is the cheaper structure.

## Comparison

| Option | German accuracy (read speech, self-reported) | Word timestamps | Size | Licence | Windows / Rust path |
|---|---|---|---|---|---|
| Whisper large-v3 | No German figure on the card; claims 10-20% fewer errors than v2 [1] | Yes via runtimes (faster-whisper, whisper.cpp) | ~1.55B params | Apache-2.0 [1] | faster-whisper (Python, needs cuBLAS+cuDNN 9 on GPU), whisper.cpp, whisper-rs |
| Whisper large-v3-turbo | Stock: Tuda-De 8.30, CV19 3.85, MLS 3.20 WER [3] | Yes (same) | 809M params, 4 decoder layers [2] | MIT [2] | same as above |
| primeline/whisper-large-v3-turbo-german | Tuda-De 6.44, CV19 3.20, MLS 2.07, all 2.63 WER [3] | Via runtimes; card shows no ggml/CT2 files itself [3] | ~0.8B (809M), BF16 | Apache-2.0 [3] | needs conversion to ggml or CT2 (ease unverified) |
| CrisperWhisper (nyrahealth) | German supported, no German number on page [8] | Yes, ~30 ms mean boundary error on read English (TIMIT), ~41 ms conversational, vendor-reported [8] | large-class | Weights non-commercial research; code MIT [8] | CT2 runtime has anti-looping mitigation [8] |
| NVIDIA Parakeet-TDT-0.6B-v3 | FLEURS de 5.04, CoVoST2 de 4.84 WER (greedy, no punctuation/case); MLS German not reported [4] | Word, segment, char via NeMo [4] | 0.6B params | CC-BY-4.0, commercial OK [4] | NeMo (Python, Linux preferred); ONNX via onnx-asr, parakeet-rs, sherpa-onnx (v3 unconfirmed there) [9][10][11] |
| NVIDIA Canary-1B-v2 | FLEURS de 4.40, CoVoST2 de 5.53 WER [5] | Word-level for transcription [5] | ~978M params | CC-BY-4.0 [5] | NeMo; onnx-asr lists it [10] |
| Voxtral-Mini-3B-2507 (Mistral) | German supported; no readable per-language numbers on the page [12] | Not mentioned [12] | ~9.5 GB GPU RAM bf16 [12] | Apache-2.0 [12] | vLLM / Transformers only; too heavy for the app |

WER caveat: cards use different normalisation and test sets. The Whisper-family German numbers (Common Voice/MLS/Tuda) are not directly comparable to Parakeet/Canary's (FLEURS/CoVoST2). Do not rank rows finely.

### Noise robustness (the closest evidence for game audio)

- Parakeet-TDT-0.6B-v3, average WER over its benchmark set with MUSAN noise/music added: clean 6.34, 10 dB 7.12, 5 dB 8.23, 0 dB 11.66, -5 dB 19.88 [4]. Additive noise, not a game mix with speech-like NPC voices, and not German-only.
- Canary-1B-v2 on LibriSpeech clean + MUSAN: 2.18 at 100 dB, 5.08 at 0 dB, 19.38 at -5 dB [5]. It also reports a hallucination metric of 134.7 characters per minute on 48 h of MUSAN (non-speech) audio [5]. The cards give no Parakeet or Whisper figure for this, so there is no like-for-like comparison.
- Whisper cards give no noise or German-conversational numbers [1][2].

## Hallucination on silence and game audio

- OpenAI's cards say Whisper output "may include texts that are not actually spoken" and is prone to repetition; beam search and temperature fallback reduce but do not remove it [1][2].
- An academic study (arXiv 2501.11378) shows Whisper hallucinates on non-speech audio, finds a recurring set of hallucination phrases, and proposes a "bag of hallucinations" post-filter that lowers WER [6]. The abstract does not mention VAD; I did not read the full paper.
- VAD guard: faster-whisper has Silero VAD built in (default removes silence over 2 s; tunable via `vad_parameters`; on by default in batched mode) [7]. whisper.cpp has `--vad` with a Silero model [13]. whisper-rs 0.16 exposes `WhisperVadContext` [14]. sherpa-onnx ships Silero VAD [11].
- Implication: VAD removes silence, but game audio (explosions, music, NPC speech) can pass as speech. Plan on VAD plus a post-filter (repetition and known-phantom-phrase blacklist, per-segment confidence). If a separate voice track exists, feed only that; whether Steam recordings keep chat separate is a map question (below).
- I found no primary source comparing Parakeet/Canary non-speech hallucination to Whisper's. Canary's 134.7 chars/min on MUSAN [5] is the only data point.

## Speed and cost per audio hour

Primary numbers are thin, and mostly not German or not our hardware.

- faster-whisper README, 13 min audio, RTX 3070 Ti, **large-v2** fp16: 1m03s (4.5 GB VRAM); batch_size=8: 17s (6.1 GB); int8 batch 8: 16s (4.5 GB) [7]. Extrapolating linearly (my arithmetic, not a measured large-v3 figure): roughly 1.3-5 min of GPU time per audio hour.
- faster-whisper **small** on CPU (i7-12700K, 8 threads, int8): 1m42s for the 13 min file [7], about 7.6x realtime. Large-class models on CPU will be several times slower; no primary CPU number for large-v3/turbo was found.
- Parakeet-TDT-0.6B-v3 RTFx 3332.74 on the HF Open ASR leaderboard eval; hardware not stated [4]. Canary-1B-v2 RTFx 749 [5]. GPU leaderboard numbers.
- onnx-asr README, **CPU** (9800X3D): Parakeet v2/v3 RTFx 36, Canary v2 RTFx 8; Cortex-A53 RTFx 1.0 for Parakeet [10]. A modern desktop CPU would do a 3 h session in about 5 min. Slower teammate laptops are unmeasured.
- whisper.cpp README gives no general speed table (benchmarks live in a GitHub issue) [13].
- Parakeet long audio: full attention up to 24 min on an A100 80GB, up to 3 h with local attention [4]. Chunk on VAD segments anyway.
- whisper.cpp model memory (README): small ~852 MB, medium ~2.1 GB, large ~3.9 GB RAM; disk small 466 MiB, medium 1.5 GiB, large 2.9 GiB (unquantized) [13].
- Cost per audio hour: local models cost only compute. The real cost is the transcript tokens sent to Claude (a few thousand words per hour of chat; my estimate, unverified).

## Integration paths

| Path | Evidence | Notes |
|---|---|---|
| faster-whisper (Python, CTranslate2) | MIT, Silero VAD, word timestamps, batched pipeline [7] | Windows GPU needs cuBLAS + cuDNN 9 (CUDA 12); README points to Purfview's standalone Windows build [7]. Fine for the dev. Poor fit for shipping (Python + CUDA libs). |
| whisper.cpp sidecar (C/C++, MIT) | CUDA, Vulkan, OpenBLAS backends; `--vad`; `-ml 1` per-word timestamps (experimental); builds on Windows with MSVC/MinGW [13] | Matches the existing ffmpeg-sidecar pattern. README does not mention prebuilt Windows binaries; check Releases. Vulkan covers non-NVIDIA GPUs. |
| `whisper-rs` 0.16 (Unlicense) | Wraps whisper.cpp; `cuda`/`vulkan`/`openblas` features; `WhisperVadContext`; DTW token timestamps (experimental) [14][15] | In-process Rust alternative to a sidecar; needs a C++ toolchain to build on Windows. |
| Parakeet via ONNX Runtime | `parakeet-rs`: TDT v3, token timestamps, some int8 variants, `cuda` feature, `ort` dependency, MIT OR Apache-2.0; README does not state Windows support [9]. onnx-asr (MIT): Parakeet v3, Windows, DirectML [10]. sherpa-onnx (Apache-2.0): Rust + C API, Windows x64, Silero VAD; v3 not in its official list, a third-party project claims it works [11] | Closest to the existing ONNX stack, but uses ONNX Runtime (`ort`), not `tract-onnx`. |
| NeMo (Python) | Reference runtime for Parakeet/Canary timestamps; Linux preferred [4][5] | Dev-only. |

## Non-speech tags (laughter, reactions)

- Whisper and the primeline fine-tune: the cards document no non-speech tags [1][2][3]. (Whisper sometimes emits bracketed sound labels; that is general knowledge, unverified here.)
- Parakeet / Canary: the cards mention no non-speech tags [4][5].
- CrisperWhisper: verbatim mode transcribes fillers, repetitions and vocal events, e.g. `[laughter]` [8]. Weights are non-commercial research only, so not shippable; a dev-only experiment is possible after checking the licence.
- So laughter should stay with the M15 EfficientAT model; transcripts add words, not laughter. Fusing laughter score with text reactions ("haha", "Alter!") is a map-level design question.

## Is keyword spotting cheaper?

- I found no primary source for a German, phrase-flexible keyword spotter that fits this. Unverified.
- Reasoning (mine): dedicated KWS needs a trained model per phrase and is brittle on free German speech. ASR on VAD-detected speech then a text search gives keywords, quotes and Claude-readable context in one pass, and Parakeet's CPU cost is already low (RTFx ~36 [10]).
- Conclusion: do not build a separate KWS; treat keywords as a filter over the transcript.

## Recommendation

1. **Dev-only first.** faster-whisper + Silero VAD + word timestamps on the dev GPU. Candidates: large-v3 (known, Apache-2.0) and primeline turbo-german (needs CT2 conversion), with Parakeet v3 via NeMo as speed/accuracy challenger. Judge all on a hand-checked slice of the 3 existing sessions. This unblocks the Claude Code gather-highlights flow without shipping anything.
2. **In-app later, only if transcripts prove useful for detection.** Parakeet-TDT-0.6B-v3 int8 ONNX via `ort` (`parakeet-rs` or sherpa-onnx): native word timestamps, German, CC-BY-4.0, best measured CPU speed (RTFx 36 on one desktop [10]). Fallback: whisper.cpp sidecar (turbo or small, quantized, Silero VAD) if `ort` on Windows is painful or Parakeet's casual-German quality disappoints.
3. Download the model on demand; do not bake it into the installer (int8 file size unverified; the model has ~600M params).

## Unverified (needs a measurement, not a citation)

- Accuracy of every option on **casual, overlapping, game-mixed German**.
- Whether Parakeet v3 hallucinates less than Whisper on game audio.
- CPU RTFx of Whisper large-v3/turbo, and of Parakeet, on a typical teammate Windows machine (only a 9800X3D Parakeet number exists [10]).
- int8 ONNX size of Parakeet v3; Windows support of `parakeet-rs`.
- Whether sherpa-onnx officially supports Parakeet v3; how easy converting primeline turbo-german to ggml/CT2 is.
- Whether `tract-onnx` can run Parakeet's TDT decoder loop (not checked; `ort` is the evidenced route).
- German-specific numbers for large-v3, Canary v2 on MLS, and Voxtral.
- Open ASR leaderboard German standings (page not readable via fetch).

## Sources

1. https://huggingface.co/openai/whisper-large-v3
2. https://huggingface.co/openai/whisper-large-v3-turbo
3. https://huggingface.co/primeline/whisper-large-v3-turbo-german
4. https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3 (and raw README)
5. https://huggingface.co/nvidia/canary-1b-v2 (and raw README)
6. https://arxiv.org/abs/2501.11378 (abstract only)
7. https://github.com/SYSTRAN/faster-whisper
8. https://github.com/nyrahealth/CrisperWhisper
9. https://github.com/altunenes/parakeet-rs
10. https://github.com/istupakov/onnx-asr
11. https://github.com/k2-fsa/sherpa-onnx
12. https://huggingface.co/mistralai/Voxtral-Mini-3B-2507
13. https://github.com/ggml-org/whisper.cpp
14. https://docs.rs/whisper-rs/latest/whisper_rs/
15. https://codeberg.org/tazz4843/whisper-rs
