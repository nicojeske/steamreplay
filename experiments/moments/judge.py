"""Claude rates moment candidates blind (wayfinder ticket "Can Claude rate moments as well as the
existing labels?").

  uv run python judge.py pool                     # widen the labelled pool with per-kind candidates
  uv run python judge.py rate <run> --model sonnet [--cond full|text] [--batch 25]

`pool` writes out/<stem>/judge_pool.json: the labelled candidates (c…) plus the top regions of the
per-kind curves that overlap none of them (k…), each under a neutral id (m001…, time order), so
Claude cannot tell labelled from new ones.

`rate` builds a dossier per candidate (German transcript −10 s…+10 s around the span; with
`--cond full` also the per-kind audio scores) and sends batches to headless Claude Code
(`claude -p`, no tools). Writes out/judge/<run>/<stem>.json with ratings, cost and tokens.
The recordings' videos and Steam timelines are gone, so there are no frames or markers.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from common import OUT, labels_dir, sessions

KIND_METHODS = {"kind_hype": 15, "kind_chaos": 15, "kind_laugh": 15}
MAX_LEN_S = 20.0
CONTEXT_S = 10.0
TRANSCRIPT = "transcript.large-v3.json"
JUDGE = OUT / "judge"

SYSTEM = """You help a group of friends find highlights in recordings of their gaming nights. They play co-op games on Steam and talk in German voice chat; Steam records game audio and voice chat mixed into one track.

You cannot hear the audio. For each candidate moment you get a machine transcript (Whisper, German; it can mishear, miss laughter and overlapping speech, and hallucinate during game noise)""" + "{scores}" + """.

Rate every candidate:
- rating: "good" (worth keeping for a recap of the evening: clearly funny, a hype/clutch play, a fail or chaos, or a memorable quote), "meh" (mildly interesting, only if the evening was slow), "bad" (nothing happens: routine callouts, game noise, small talk).
- kind: "funny", "hype", "fail_chaos", "story_quote" or "none".
- score: 0-100, how highlight-worthy, comparable across candidates (used for ranking).
- reason: at most 15 words, English.

Most candidates come from an automatic detector and many are false alarms; judge each on its own evidence. Answer with only a JSON array, one object per candidate in the given order: [{"id": "m001", "rating": "...", "kind": "...", "score": 0, "reason": "..."}]."""

SCORES_NOTE = """, and audio-model scores for the candidate's span: laughter, shout/scream/cheer and explosion/crash, each as the span's peak probability and its percentile within the whole recording (99 = louder than 99 % of the recording for that sound)"""


def overlaps(a0: float, a1: float, b0: float, b1: float) -> bool:
    return a0 < b1 and b0 < a1


def build_pool() -> None:
    for stem in sessions():
        labelled = json.loads((labels_dir() / f"{stem}.pool.json").read_text())["candidates"]
        cands = [{"poolId": c["id"], "startS": c["startS"], "endS": c["endS"], "source": "labelled"} for c in labelled]
        added = 0
        for method, top in KIND_METHODS.items():
            regs = json.loads((OUT / stem / f"{method}.json").read_text())["regions"]
            n = 0
            for r in regs:
                if n == top:
                    break
                a, b = r["startS"], min(r["endS"], r["startS"] + MAX_LEN_S)
                if any(overlaps(a, b, c["startS"], c["endS"]) for c in cands):
                    continue
                added += 1
                cands.append({"poolId": f"k{added:03d}", "startS": round(a, 2), "endS": round(b, 2), "source": method})
                n += 1
        cands.sort(key=lambda c: c["startS"])
        for i, c in enumerate(cands, 1):
            c["id"] = f"m{i:03d}"
        (OUT / stem / "judge_pool.json").write_text(json.dumps({"candidates": cands}, indent=1))
        print(f"{stem}: {len(labelled)} labelled + {added} per-kind = {len(cands)}")


class Scores:
    """Per-kind curves at 1 Hz, as span peak and within-recording percentile."""

    def __init__(self, stem: str):
        self.curves = {}
        for m, name in [("kind_laugh", "laughter"), ("kind_hype", "shout/cheer"), ("kind_chaos", "explosion/crash")]:
            z = np.load(OUT / stem / f"{m}.npz")
            self.curves[name] = (z["curve"], float(z["hz"]), np.sort(z["curve"]))

    def describe(self, a: float, b: float) -> str:
        parts = []
        for name, (c, hz, sorted_c) in self.curves.items():
            seg = c[int(a * hz) : max(int(a * hz) + 1, int(np.ceil(b * hz)))]
            peak = float(seg.max()) if len(seg) else 0.0
            pct = 100.0 * np.searchsorted(sorted_c, peak) / len(sorted_c)
            parts.append(f"{name} {peak:.2f} (pct {pct:.1f})")
        return "Audio scores: " + ", ".join(parts)


def fmt_t(s: float) -> str:
    s = max(0, int(s))
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}"


def transcript_excerpt(segs: list[dict], a: float, b: float) -> str:
    lo, hi = a - CONTEXT_S, b + CONTEXT_S
    words = [w for s in segs for w in s["words"] if w[1] > lo and w[0] < hi]
    # Lines break on a pause > 1 s, at the span edges, or after 14 words.
    groups: list[list] = []
    for w in words:
        inside = overlaps(w[0], w[1], a, b)
        g = groups[-1] if groups else None
        if g is None or w[0] - g[-1][1] > 1.0 or inside != g[0][3] or len(g) >= 14:
            groups.append([])
        groups[-1].append([*w, inside])
    lines = [f"{'>' if g[0][3] else ' '} [{g[0][0] - a:+5.1f}s] {' '.join(w[2] for w in g)}" for g in groups]
    return "\n".join(lines) if lines else "  (no speech recognised)"


def dossier(c: dict, segs: list[dict], scores: Scores | None) -> str:
    a, b = c["startS"], c["endS"]
    out = [f"### {c['id']}  at {fmt_t(a)}, span {b - a:.0f} s"]
    if scores:
        out.append(scores.describe(a, b))
    out.append("Transcript (times relative to span start; '>' = line inside the span):")
    out.append(transcript_excerpt(segs, a, b))
    return "\n".join(out)


def call_claude(model: str, system: str, prompt: str) -> dict:
    with tempfile.TemporaryDirectory() as cwd:  # no project CLAUDE.md, no session left behind
        p = subprocess.run(
            ["claude", "-p", "--model", model, "--output-format", "json", "--tools", "", "--strict-mcp-config",
             "--no-session-persistence", "--system-prompt", system],
            input=prompt, capture_output=True, text=True, cwd=cwd, timeout=900,
        )
    if p.returncode != 0:
        raise RuntimeError(p.stderr[-2000:] or p.stdout[-2000:])
    return json.loads(p.stdout)


def parse_ratings(text: str) -> list[dict]:
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        raise ValueError(f"no JSON array in: {text[:500]}")
    return json.loads(m.group(0))


def rate(run: str, model: str, cond: str, batch: int, workers: int, transcript: str = TRANSCRIPT) -> None:
    system = SYSTEM.replace("{scores}", SCORES_NOTE if cond == "full" else "")
    outdir = JUDGE / run
    outdir.mkdir(parents=True, exist_ok=True)
    jobs = []
    for stem in sessions():
        cands = json.loads((OUT / stem / "judge_pool.json").read_text())["candidates"]
        segs = json.loads((OUT / stem / transcript).read_text())["segments"]
        scores = Scores(stem) if cond == "full" else None
        for i in range(0, len(cands), batch):
            chunk = cands[i : i + batch]
            prompt = f"Recording of one gaming night, {len(cands)} candidates in total; this batch has {len(chunk)}.\n\n"
            prompt += "\n\n".join(dossier(c, segs, scores) for c in chunk)
            jobs.append((stem, chunk, prompt))
    (outdir / "example_prompt.txt").write_text(system + "\n\n=====\n\n" + jobs[0][2])

    def work(job):
        stem, chunk, prompt = job
        for attempt in range(3):
            try:
                r = call_claude(model, system, prompt)
                ratings = parse_ratings(r["result"])
                got = {x["id"] for x in ratings}
                missing = [c["id"] for c in chunk if c["id"] not in got]
                if missing:
                    raise ValueError(f"missing {missing}")
                return stem, ratings, r
            except Exception as e:  # noqa: BLE001
                print(f"{stem} batch retry {attempt + 1}: {e}", flush=True)
        raise RuntimeError(f"{stem}: batch failed 3 times")

    with ThreadPoolExecutor(workers) as ex:
        results = list(ex.map(work, jobs))
    by_stem: dict[str, dict] = {}
    for stem, ratings, r in results:
        d = by_stem.setdefault(stem, {"model": model, "cond": cond, "ratings": [], "costUsd": 0.0, "durationMs": 0, "usage": []})
        d["ratings"] += ratings
        d["costUsd"] += r.get("total_cost_usd", 0.0)
        d["durationMs"] += r.get("duration_ms", 0)
        d["usage"].append({"usage": r.get("usage"), "modelUsage": r.get("modelUsage")})
    total = 0.0
    for stem, d in by_stem.items():
        (outdir / f"{stem}.json").write_text(json.dumps(d, ensure_ascii=False, indent=1))
        total += d["costUsd"]
        print(f"{run} {stem}: {len(d['ratings'])} ratings, ${d['costUsd']:.3f}")
    print(f"{run}: ${total:.3f} total")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("pool")
    r = sub.add_parser("rate")
    r.add_argument("run")
    r.add_argument("--model", default="sonnet")
    r.add_argument("--cond", choices=["full", "text"], default="full")
    r.add_argument("--batch", type=int, default=25)
    r.add_argument("--workers", type=int, default=4)
    r.add_argument("--transcript", default=TRANSCRIPT, help="out/<stem>/ file name, e.g. transcript.turbo.json")
    a = ap.parse_args()
    if a.cmd == "pool":
        build_pool()
    else:
        rate(a.run, a.model, a.cond, a.batch, a.workers, a.transcript)
