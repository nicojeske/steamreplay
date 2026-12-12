"""Transcription engine candidates (wayfinder ticket "Which Rust transcription engine do we ship?").

Every engine gets the same speech chunks: Silero VAD + collect_chunks exactly as faster-whisper's
BatchedInferencePipeline builds them for transcript.large-v3.json, so only the model differs.

  uv run python asr_bench.py run fw large-v3 --tag large-v3-rerun          # chunking noise floor
  uv run python asr_bench.py run fw deepdml/faster-whisper-large-v3-turbo-ct2 --tag turbo
  uv run python asr_bench.py run fw models/ct2-turbo-german --tag turbo-german
  uv run --with 'onnx-asr[hub]' python asr_bench.py run parakeet --tag parakeet-int8
  uv run --with pywhispercpp python asr_bench.py run wcpp models/ggml-large-v3-turbo-q8_0.bin --tag wcpp-turbo-q8 --device cpu --limit-s 600
  … add --device cpu --threads N --limit-s 600 for a CPU speed slice (writes nothing but the timing)
  uv run --with jiwer python asr_bench.py compare large-v3 large-v3-rerun turbo …   → out/asr/report.md

Writes out/<stem>/transcript.<tag>.json in transcribe.py's format, so judge.py can use it.
"""

from __future__ import annotations

import argparse
import json
import re
import time
from collections import Counter
from pathlib import Path

import numpy as np

from common import OUT, load_audio, sessions

SR = 16000


def vad_chunks(x: np.ndarray):
    from faster_whisper.vad import VadOptions, collect_chunks, get_speech_timestamps

    opts = VadOptions(max_speech_duration_s=30, min_silence_duration_ms=160)
    stamps = get_speech_timestamps(x, opts)
    chunks, meta = collect_chunks(x, stamps, max_duration=30)
    return stamps, chunks, meta


def run_fw(model_id: str, x: np.ndarray, device: str, threads: int) -> list[dict]:
    from faster_whisper import BatchedInferencePipeline, WhisperModel

    ct = "float16" if device == "cuda" else "int8"
    model = WhisperModel(model_id, device=device, compute_type=ct, cpu_threads=threads)
    pipe = BatchedInferencePipeline(model)
    it, _ = pipe.transcribe(
        x, language="de", batch_size=8 if device == "cuda" else 4, vad_filter=True,
        word_timestamps=True, condition_on_previous_text=False,
    )
    return [
        {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip(),
         "words": [[round(w.start, 2), round(w.end, 2), w.word.strip()] for w in (s.words or [])]}
        for s in it
    ]


def run_parakeet(x: np.ndarray, device: str, threads: int) -> list[dict]:
    import onnx_asr
    import onnxruntime as ort
    from faster_whisper.vad import SpeechTimestampsMap

    so = ort.SessionOptions()
    if threads:
        so.intra_op_num_threads = threads
    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if device == "cuda" else ["CPUExecutionProvider"]
    model = onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", quantization="int8", sess_options=so,
                                providers=providers).with_timestamps()
    stamps, chunks, meta = vad_chunks(x)
    tmap = SpeechTimestampsMap(stamps, SR)
    segs = []
    for audio, m in zip(chunks, meta):
        if len(audio) < SR // 10:
            continue
        r = model.recognize(audio)
        words: list[list] = []
        for tok, t0, t1 in zip(r.tokens, r.timestamps, r.end_timestamps):
            if tok.startswith(" ") or not words:
                words.append([t0, t1, tok.strip()])
            else:
                words[-1][1] = t1
                words[-1][2] += tok
        words = [w for w in words if w[2]]
        if not words:
            continue
        orig = lambda t, end=False: tmap.get_original_time(m["offset"] + t, is_end=end)  # noqa: E731
        words = [[orig(a), orig(b, True), w] for a, b, w in words]
        segs.append({"start": words[0][0], "end": words[-1][1], "text": r.text.strip(), "words": words})
    return segs


def run_wcpp(model_path: str, x: np.ndarray, threads: int) -> list[dict]:
    """whisper.cpp (pywhispercpp CPU wheel), the engine behind whisper-rs; speed only, no word timestamps."""
    from pywhispercpp.model import Model

    model = Model(model_path, n_threads=threads or 8, language="de", print_progress=False, print_realtime=False)
    _, chunks, meta = vad_chunks(x)
    segs = []
    for audio, m in zip(chunks, meta):
        for s in model.transcribe(audio):
            segs.append({"start": m["offset"] + s.t0 / 100, "end": m["offset"] + s.t1 / 100, "text": s.text.strip(), "words": []})
    return segs


def run(engine: str, model: str | None, tag: str, device: str, threads: int, limit_s: float, stems: list[str]) -> None:
    for stem in stems:
        x = load_audio(stem, SR)
        if limit_s:
            x = x[int(600 * SR): int((600 + limit_s) * SR)]  # skip the lobby minutes
        t0 = time.perf_counter()
        segs = (run_fw(model, x, device, threads) if engine == "fw"
                else run_wcpp(model, x, threads) if engine == "wcpp" else run_parakeet(x, device, threads))
        dt = time.perf_counter() - t0
        audio_s = len(x) / SR
        words = sum(len(s["words"]) for s in segs)
        print(f"{tag} {device} {stem}: {words} words, {dt:.1f} s for {audio_s / 3600:.2f} h → {audio_s / dt:.0f}× realtime", flush=True)
        if limit_s:
            log = OUT / "asr" / "speed.jsonl"
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open("a") as f:
                f.write(json.dumps({"tag": tag, "device": device, "threads": threads, "stem": stem,
                                    "audioS": audio_s, "runtimeS": dt}) + "\n")
            continue
        (OUT / stem / f"transcript.{tag}.json").write_text(json.dumps(
            {"model": model or engine, "device": device, "runtimeS": dt, "audioS": audio_s, "segments": segs},
            ensure_ascii=False, indent=0))


# --- comparison -------------------------------------------------------------------------------

# Whisper's classic training-data hallucinations, German and English.
HALLU = re.compile(r"untertitel|zdf|amara|copyright|vielen dank (fürs|für's|für das|für ihre) (zuschauen|zuhören|aufmerksamkeit)"
                   r"|abonnier|thanks for watching|bis zum nächsten mal|\bswr\b|\bwdr\b|\bfunk\b", re.I)


def norm(t: str) -> list[str]:
    t = t.lower().replace("ß", "ss")
    t = re.sub(r"[^\wäöü' ]+", " ", t)
    return t.split()


def words_of(stem: str, tag: str) -> list[list]:
    d = json.loads((OUT / stem / f"transcript.{tag}.json").read_text())
    return [w for s in d["segments"] for w in s["words"]]


def loops(ws: list[str], n: int = 3, rep: int = 4) -> int:
    """Words inside an n-gram repeated ≥ rep times back to back (Whisper's looping failure)."""
    bad = 0
    i = 0
    while i + n <= len(ws):
        g = ws[i:i + n]
        k = 1
        while ws[i + k * n: i + (k + 1) * n] == g:
            k += 1
        if k >= rep:
            bad += k * n
            i += k * n
        else:
            i += 1
    return bad


def windows(words: list[list], dur: float, win: float = 10.0) -> list[list[str]]:
    out: list[list[str]] = [[] for _ in range(int(dur // win) + 1)]
    for a, b, w in words:
        out[min(int(((a + b) / 2) // win), len(out) - 1)] += norm(w)
    return out


def compare(ref: str, tags: list[str]) -> None:
    import jiwer

    rows, solo = [], {}
    for tag in tags:
        tot = Counter()
        solo[tag] = []
        for stem in sessions():
            meta = json.loads((OUT / stem / f"transcript.{tag}.json").read_text())
            rw, hw = words_of(stem, ref), words_of(stem, tag)
            rwin, hwin = windows(rw, meta["audioS"]), windows(hw, meta["audioS"])
            # WER over 10 s windows, so one dropped segment cannot shift the whole alignment.
            r_txt = [" ".join(w) or "<none>" for w in rwin]
            h_txt = [" ".join(w) or "<none>" for w in hwin]
            o = jiwer.process_words(r_txt, h_txt)
            tot["sub"] += o.substitutions
            tot["del"] += o.deletions
            tot["ins"] += o.insertions
            tot["ref"] += sum(len(w) for w in rwin)
            tot["hyp"] += sum(len(w) for w in hwin)
            flat = [x for w in hwin for x in w]
            tot["loop"] += loops(flat)
            tot["hallu"] += sum(1 for _, _, w in hw if HALLU.search(w)) + len(HALLU.findall(" ".join(flat)))
            for i, (r, h) in enumerate(zip(rwin, hwin)):
                if len(h) >= 4 and not r:
                    tot["onlyHyp"] += 1
                    solo[tag].append(f"{stem[-15:]} {i * 10 // 60}:{i * 10 % 60:02d} +{' '.join(h)[:120]}")
                if len(r) >= 4 and not h:
                    tot["onlyRef"] += 1
                    solo[tag].append(f"{stem[-15:]} {i * 10 // 60}:{i * 10 % 60:02d} -{' '.join(r)[:120]}")
            tot["audioS"] += meta["audioS"]
            tot["runtimeS"] += meta["runtimeS"]
            tot["dev_" + meta.get("device", "cuda")] = 1
        rows.append((tag, tot))

    lines = [f"# Transcription candidates vs `{ref}`", "",
             f"{len(sessions())} sessions. WER counted per 10 s window (normalised: lowercase, no punctuation). "
             "`only hyp` = windows where the candidate writes ≥ 4 words and the reference none (hallucination or "
             "the reference missed speech); `only ref` the reverse. `loop` = words in an n-gram repeated ≥ 4× back to back; "
             "`hallu` = classic Whisper phrases (Untertitel, ZDF, Amara, Vielen Dank fürs Zuschauen …).", "",
             "| Candidate | WER vs ref | sub | del | ins | words (ref) | only hyp | only ref | loop | hallu | × realtime |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for tag, t in rows:
        wer = (t["sub"] + t["del"] + t["ins"]) / t["ref"]
        lines.append(f"| `{tag}` | {wer:.3f} | {t['sub']} | {t['del']} | {t['ins']} | {t['hyp']} ({t['ref']}) | "
                     f"{t['onlyHyp']} | {t['onlyRef']} | {t['loop']} | {t['hallu']} | {t['audioS'] / t['runtimeS']:.0f} |")
    lines += ["", "## Windows only one side transcribes", ""]
    for tag in tags:
        lines += [f"### `{tag}`", "", *[f"- {s}" for s in solo[tag][:40]], ""]
    out = OUT / "asr" / "report.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines))
    print("\n".join(lines[:12 + len(rows)]))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("engine", choices=["fw", "wcpp", "parakeet"])
    r.add_argument("model", nargs="?")
    r.add_argument("--tag", required=True)
    r.add_argument("--device", default="cuda")
    r.add_argument("--threads", type=int, default=0)
    r.add_argument("--limit-s", type=float, default=0)
    r.add_argument("--stems", nargs="*")
    c = sub.add_parser("compare")
    c.add_argument("ref")
    c.add_argument("tags", nargs="+")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a.engine, a.model, a.tag, a.device, a.threads, a.limit_s, a.stems or sessions())
    else:
        compare(a.ref, a.tags)
