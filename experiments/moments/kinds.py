"""Per-kind curves from one mn10 pass (detection-improvements research, cheap win 2).

  uv run python kinds.py [stems…]

Keeps all 527 AudioSet probabilities (out/<stem>/effat_all.npz, float16) and writes methods
`kind_laugh`, `kind_hype` (shout/scream/cheer) and `kind_chaos` (explosion/crash).
"""

from __future__ import annotations

import sys

import numpy as np

from common import LAUGH, OUT, SHOUT, Timer, batched, class_indices, load_audio, save_method, sessions, windows
from taggers import EfficientAT

CHAOS = ["Explosion", "Boom", "Smash, crash", "Bang", "Breaking", "Shatter"]
KINDS = {"kind_laugh": LAUGH, "kind_hype": SHOUT, "kind_chaos": CHAOS}


def main(stems: list[str]) -> None:
    m = EfficientAT()
    for stem in stems:
        x = load_audio(stem, m.sr)
        rows = []
        with Timer() as t:
            for batch in batched(windows(x, m.sr, m.win_s, m.hop_s), m.batch):
                rows.append(m(np.stack([w for _, w in batch])))
        probs = np.concatenate(rows).astype(np.float32)
        hz = 1.0 / m.hop_s
        shift = int(round((m.win_s / 2) * hz))
        probs = np.concatenate([np.repeat(probs[:1], shift, axis=0), probs])[: len(probs)]
        (OUT / stem).mkdir(parents=True, exist_ok=True)
        np.savez_compressed(OUT / stem / "effat_all.npz", probs=probs.astype(np.float16), hz=np.float32(hz), classes=np.array(m.labels))
        for method, names in KINDS.items():
            idx = class_indices(m.labels, names)
            save_method(stem, method, probs[:, idx].max(axis=1), hz, t.s)


if __name__ == "__main__":
    main(sys.argv[1:] or sessions())
