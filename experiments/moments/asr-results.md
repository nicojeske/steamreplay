# Transcription engine candidates: results

Wayfinder ticket "Which Rust transcription engine do we ship?". Script: `asr_bench.py`. Judge runs: `judge.py rate … --transcript`. 3 sessions, 5.0 h audio, German voice chat mixed with game audio. Reference: faster-whisper large-v3 (`transcribe.py`). Every candidate gets the same Silero VAD chunks as the reference.

**Decision: Parakeet TDT 0.6b v3, int8 ONNX, on CPU through the `ort` crate.**

## Agreement with large-v3 and failure modes

WER is counted per 10 s window (lowercase, no punctuation). It measures agreement, not accuracy: no candidate has ground truth. `only ref` counts windows where large-v3 writes at least 4 words and the candidate none. `loop` counts words in a 3-gram repeated at least 4 times back to back.

| Candidate | WER vs large-v3 | words (large-v3: 17222) | only ref | loop |
|---|---|---|---|---|
| large-v3 rerun (chunking noise) | 0.006 | 17249 | 0 | 222 (`ei ei ei` ×74, also in the reference) |
| turbo (`deepdml/faster-whisper-large-v3-turbo-ct2`) | 0.284 | 16561 | 11 | 0 |
| turbo-german (`primeline/whisper-large-v3-turbo-german`, self-converted) | 0.289 | 17258 | 11 | 237 (`da`, `du`, `nein`, `oh` ×10–25) |
| parakeet-int8 (`istupakov/parakeet-tdt-0.6b-v3-onnx`) | 0.441 | 14035 | 25 | 0 |

No candidate produced the classic Whisper hallucinations ("Untertitel", "ZDF", "Vielen Dank fürs Zuschauen"). Parakeet drops words in overlapping, noisy crosstalk: it writes about 19 % fewer words. Where everybody talks clearly, all four engines read alike.

## Judge (Opus, full dossier: transcript + audio scores)

The ticket's bar: with a candidate's transcripts, Claude's ratings should stay close to the large-v3 ones. The table compares each run with `opus-full` (large-v3) on all 273 pool candidates. `opus-full-rep` is the same transcript again, so it gives the run-to-run noise.

| Run | κ 3-class vs opus-full | κ linear | good agrees | Spearman (score) | κ vs human labels | pool P@10 (human labels) |
|---|---|---|---|---|---|---|
| `opus-full-rep` (large-v3) | 0.76 | 0.80 | 0.97 | 0.97 | 0.45 | 0.82 |
| `opus-turbo` | 0.69 | 0.74 | 0.94 | 0.94 | 0.46 | 0.70 |
| `opus-turbo-german` | 0.66 | 0.72 | 0.96 | 0.94 | 0.40 | 0.78 |
| `opus-parakeet` | 0.68 | 0.73 | 0.93 | 0.94 | 0.41 | 0.75 |

`opus-full` itself: κ 0.51 vs the human labels, pool P@10 0.82. Swapping large-v3 for any candidate lowers agreement by the same amount (κ 0.66–0.69 against a 0.76 noise floor, Spearman 0.94 against 0.97), so the judge cannot tell the candidates apart. P@10 rests on 30 items (one item = 0.03). Each run cost about $0.95.

## Speed and size

The CPU slice is 20 min of speech-dense audio (session `…20261015_210120`, 2044 words), on a Ryzen 9 9950X3D. The GPU is an RTX 4080 that was also running a game.

| Engine | CPU 8 threads | GPU | Model on disk |
|---|---|---|---|
| Parakeet int8, onnxruntime (CPU EP) | 79× realtime (62× on 4 threads) | not measured | 640 MB (encoder 622 MB, decoder 18 MB) |
| whisper.cpp turbo q8_0 (pywhispercpp wheel, AVX2, no AVX-512) | 7× | — | 834 MB (f16: 1.6 GB) |
| CTranslate2 turbo int8 | 17× | 320× (fp16) | 1.6 GB |
| CTranslate2 large-v3 | — | 164× (fp16) | 2.9 GB |
| Parakeet int8 in **tract** 0.23.9 (Rust probe, fixed 30 s input) | 5.3 s per 30 s chunk, about 6× | — | same |

The full sessions, which include silence, ran on CPU at 47–119× realtime for Parakeet. A teammate's CPU is slower, and Windows was not measured. Parakeet keeps a 5–10× margin over whisper on CPU, so no GPU is needed.

## Rust integration notes

- **Parakeet via `ort`:** a new native dependency, a prebuilt onnxruntime library shipped with the app. Our ONNX models so far run on pure-Rust tract. The pipeline needs mel features (128 bins, NeMo preprocessing), the TDT greedy decode over `decoder_joint` and the SentencePiece vocab (`vocab.txt`), plus Silero VAD chunking (≤ 30 s). The `onnx-asr` Python package is the reference implementation for all of these.
- **tract** loads the int8 encoder only with `with_ignore_output_shapes(true).with_ignore_value_info(true)` and a fixed batch of 1. It runs, but about 10× slower than onnxruntime.
- **whisper-rs** needs cmake and a C++ toolchain in the build, and CUDA or Vulkan build features for GPU.
