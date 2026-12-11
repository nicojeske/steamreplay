"""Scores the Claude judge runs against the committed labels.

  STEAMREPLAY_LABELS_DIR=labels uv run python judge_eval.py run1 run2 …   → out/judge/report.md

Per run: agreement on the labelled candidates (accuracy, Cohen's kappa 3-class / linear-weighted /
good-vs-rest), P@10 when Claude's score ranks the pool, the laughter curve's top N re-ranked by
Claude, whether Claude's labels rank detectors like the human labels do, kinds, and cost.
"""

from __future__ import annotations

import json
import sys
from collections import Counter

import numpy as np

from common import OUT, sessions
from eval import load_labels, score_method
from judge import JUDGE

R = ["good", "meh", "bad"]
ORD = {"good": 2, "meh": 1, "bad": 0}
AUDIO_H = None


def kappa(a: list[str], b: list[str], cats: list[str], weighted: bool = False) -> float:
    k = len(cats)
    idx = {c: i for i, c in enumerate(cats)}
    m = np.zeros((k, k))
    for x, y in zip(a, b):
        m[idx[x], idx[y]] += 1
    n = m.sum()
    if weighted:
        w = np.array([[abs(i - j) / (k - 1) for j in range(k)] for i in range(k)])
    else:
        w = 1 - np.eye(k)
    exp = np.outer(m.sum(1), m.sum(0)) / n
    return float(1 - (w * m).sum() / (w * exp).sum())


def claude_key(r: dict) -> float:
    return ORD[r["rating"]] * 1000 + float(r["score"])


def load_run(run: str) -> dict:
    out = {}
    for stem in sessions():
        p = JUDGE / run / f"{stem}.json"
        if not p.exists():
            continue
        d = json.loads(p.read_text())
        pool = {c["id"]: c for c in json.loads((OUT / stem / "judge_pool.json").read_text())["candidates"]}
        rated = []
        for r in d["ratings"]:
            c = pool[r["id"]]
            rated.append({**c, **r})
        out[stem] = {"rated": rated, "cost": d["costUsd"], "model": d["model"], "cond": d["cond"], "usage": d["usage"]}
    return out


def human(stem: str) -> dict[str, str]:
    return {lab["candidateId"]: lab["rating"] for lab in load_labels(stem)}


def regions_of(stem: str, method: str) -> list[dict]:
    if method == "loud":
        return json.loads((OUT / stem / "loud.json").read_text())["regions"]
    return json.loads((OUT / stem / f"{method}.json").read_text())["regions"]


def best_match(r: dict, rated: list[dict]) -> dict | None:
    best, bo = None, 0.0
    for c in rated:
        o = min(r["endS"], c["endS"]) - max(r["startS"], c["startS"])
        if o > bo:
            best, bo = c, o
    return best


def as_labels(rated: list[dict]) -> list[dict]:
    return [{"startS": c["startS"], "endS": c["endS"], "rating": c["rating"]} for c in rated]


def tokens(usage: list[dict]) -> tuple[int, int]:
    i = o = 0
    for u in usage:
        uu = u["usage"] or {}
        i += uu.get("input_tokens", 0) + uu.get("cache_read_input_tokens", 0) + uu.get("cache_creation_input_tokens", 0)
        o += uu.get("output_tokens", 0)
    return i, o


def report(runs: list[str]) -> None:
    audio_h = sum(json.loads((OUT / s / "kind_laugh.json").read_text())["audioS"] for s in sessions()) / 3600
    L = ["# Claude as judge: results", "", f"{len(sessions())} sessions, {audio_h:.2f} h audio. Labels: committed M14 ratings (laughter-oriented).", ""]

    # Agreement
    L += ["## Agreement with the human labels", "", "| Run | model | cond | n | acc | κ 3-class | κ linear-weighted | acc good-vs-rest | κ good-vs-rest |", "|---|---|---|---|---|---|---|---|---|"]
    confusions = {}
    data = {run: load_run(run) for run in runs}
    for run, d in data.items():
        h, c = [], []
        for stem, x in d.items():
            hm = human(stem)
            for r in x["rated"]:
                if r["source"] == "labelled" and r["poolId"] in hm:
                    h.append(hm[r["poolId"]])
                    c.append(r["rating"])
        hb = ["good" if v == "good" else "rest" for v in h]
        cb = ["good" if v == "good" else "rest" for v in c]
        acc = np.mean([a == b for a, b in zip(h, c)])
        accb = np.mean([a == b for a, b in zip(hb, cb)])
        any_ = next(iter(d.values()))
        L.append(
            f"| `{run}` | {any_['model']} | {any_['cond']} | {len(h)} | {acc:.2f} | {kappa(h, c, R):.2f} | "
            f"{kappa(h, c, R, weighted=True):.2f} | {accb:.2f} | {kappa(hb, cb, ['good', 'rest']):.2f} |"
        )
        confusions[run] = Counter(zip(h, c))
    L += ["", "Confusion (rows human, columns Claude: good / meh / bad):", ""]
    for run, cm in confusions.items():
        rows = "; ".join(f"{hr}: " + "/".join(str(cm[(hr, cr)]) for cr in R) for hr in R)
        L.append(f"- `{run}`: {rows}")

    # Ranking
    L += ["", "## Ranking (P@10, mean over sessions; labels = human)", "",
          "`laugh` = laughter curve alone (kind_laugh regions). `rerank@N` = the laughter top N re-ordered by Claude (rating, then score). `pool` = every pool candidate ordered by Claude (unl@10 = share of its top 10 without a human label).", "",
          "| Run | laugh | rerank@20 | rerank@30 | pool | pool unl@10 |", "|---|---|---|---|---|---|"]
    for run, d in data.items():
        cols = {"laugh": [], "rr20": [], "rr30": [], "pool": [], "unl": []}
        for stem, x in d.items():
            labels = load_labels(stem)
            laugh = regions_of(stem, "kind_laugh")
            cols["laugh"].append(score_method(laugh, labels)["P@10"])
            for n, key in [(20, "rr20"), (30, "rr30")]:
                top = laugh[:n]
                keyed = []
                for i, r in enumerate(top):
                    m = best_match(r, x["rated"])
                    keyed.append((-(claude_key(m)) if m else 0.0, i, r))
                cols[key].append(score_method([r for *_, r in sorted(keyed, key=lambda t: (t[0], t[1]))], labels)["P@10"])
            ranked = sorted(x["rated"], key=lambda r: -claude_key(r))
            sc = score_method(ranked, labels)
            cols["pool"].append(sc["P@10"])
            cols["unl"].append(sc["unl@10"])
        L.append(f"| `{run}` | " + " | ".join(f"{np.mean(v):.2f}" for v in cols.values()) + " |")

    # Claude as labeller: does it rank detectors the same way?
    L += ["", "## Claude's labels as ground truth", "",
          "P@10 per detector, scored once with the human labels and once with Claude's ratings of the same candidates (labelled pool only, so both see the same moments).", ""]
    methods = ["kind_laugh", "kind_hype", "kind_chaos", "loud"]
    L += ["| Detector | human | " + " | ".join(f"`{r}`" for r in runs) + " |", "|---" * (len(runs) + 2) + "|"]
    for m in methods:
        hv = [score_method(regions_of(s, m), load_labels(s))["P@10"] for s in sessions()]
        row = [f"{np.mean(hv):.2f}"]
        for run, d in data.items():
            cv = [score_method(regions_of(s, m), as_labels([r for r in x["rated"] if r["source"] == "labelled"]))["P@10"] for s, x in d.items()]
            row.append(f"{np.mean(cv):.2f}")
        L.append(f"| `{m}` | " + " | ".join(row) + " |")

    # Kinds
    L += ["", "## Kinds and the widened pool", "",
          "Ratings by candidate source (`labelled` = M14 pool; `kind_*` = new candidates from per-kind curves, no human label), and the kinds Claude gave its good picks.", ""]
    for run, d in data.items():
        by_src: dict[str, Counter] = {}
        kinds: Counter = Counter()
        for x in d.values():
            for r in x["rated"]:
                by_src.setdefault(r["source"], Counter())[r["rating"]] += 1
                if r["rating"] == "good":
                    kinds[(r["source"], r["kind"])] += 1
        src = "; ".join(f"{s}: " + "/".join(str(c[k]) for k in R) for s, c in sorted(by_src.items()))
        L.append(f"- `{run}` good/meh/bad by source: {src}")
        L.append(f"  - good picks by kind: " + ", ".join(f"{s.replace('labelled', 'lab')}:{k} {n}" for (s, k), n in sorted(kinds.items())))

    # Cost
    L += ["", "## Cost", "", "| Run | model | $ total | $ per audio h | input tok | output tok |", "|---|---|---|---|---|---|"]
    for run, d in data.items():
        cost = sum(x["cost"] for x in d.values())
        ti = to = 0
        for x in d.values():
            a, b = tokens(x["usage"])
            ti += a
            to += b
        L.append(f"| `{run}` | {next(iter(d.values()))['model']} | {cost:.2f} | {cost / audio_h:.2f} | {ti} | {to} |")
    tr = [json.loads((OUT / s / "transcript.large-v3.json").read_text()) for s in sessions()]
    L += ["", f"Transcription (faster-whisper large-v3, fp16, RTX 4080, batched + VAD): {sum(t['runtimeS'] for t in tr):.0f} s for {audio_h:.2f} h = {sum(t['runtimeS'] for t in tr) / audio_h:.0f} s per audio hour."]

    (JUDGE / "report.md").write_text("\n".join(L) + "\n")
    print("\n".join(L))


if __name__ == "__main__":
    report(sys.argv[1:])
