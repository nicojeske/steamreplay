# Can Claude rate moments as well as the existing labels?

Experiment for the wayfinder ticket of the same name (map: "Wayfinder: automated highlight gathering"). Run 2026-12-11.

## Setup

- **Data:** the 3 labelled M14 sessions (5.0 h, 141 human ratings: 50 good, 22 meh, 69 bad; one labeller, laughter-oriented). Their videos and Steam timelines have since been rotated out by Steam, so **no frames and no markers** were available: dossiers are transcript + audio scores only.
- **Transcript:** faster-whisper large-v3, fp16, batched, built-in Silero VAD, word timestamps, `language="de"` (`transcribe.py`). 17 s per audio hour on the RTX 4080.
- **Pool:** the 144 labelled candidates plus 129 new ones from per-kind curves of one mn10 pass (`kinds.py`: laughter, shout/scream/cheer, explosion/crash; top 15 each that overlap nothing labelled). All renamed `m001…` in time order, so Claude can't tell labelled from new.
- **Dossier per candidate:** transcript −10 s…+10 s around the span with the in-span lines marked; with `full`, also each kind's peak probability and within-recording percentile (`judge.py`; see `out/judge/<run>/example_prompt.txt`).
- **Judge:** headless Claude Code (`claude -p`, no tools, own system prompt), 25 candidates per call. Output: good/meh/bad, kind, 0–100 score, short reason.
- **Runs:** Sonnet 5.5, Opus 5.5 and Haiku 5.5 with scores (`full`); Sonnet transcript-only (`text`).

Reproduce: `transcribe.py`, `kinds.py`, `judge.py pool`, `judge.py rate <run> --model … --cond …`, `judge_eval.py <runs…>` (with `STEAMREPLAY_LABELS_DIR=labels`).

## Findings

1. **Agreement is moderate, best with Opus:** 3-class κ 0.51 (bootstrap 95 % CI 0.39–0.61), linear-weighted κ 0.63, 67 % exact. Sonnet κ 0.32 (0.20–0.43), Haiku 0.39 (0.27–0.50). Claude errs conservative: Opus calls 22 of the 50 human "good" moments "meh" and none "bad"; it almost never calls a human "bad" moment "good" (2/69). There is no second human labeller, so the human–human ceiling is unknown.
2. **Claude's labels rank detectors like the human labels do.** Scoring each detector's top 10 with Opus's ratings instead of the human ones: laughter 0.75 vs 0.77, hype 0.47 vs 0.50, chaos 0.05 vs 0.07, loudness 0.38 vs 0.35. Same order, within about 0.05. Sonnet keeps the order except that it puts loudness lower (0.25). This is what "Claude stands in for labelling" needs: a relative comparison of detectors, not exact labels.
3. **The transcript alone is not enough.** Without the audio scores, Sonnet's good-vs-rest κ falls from 0.46 to 0.20, and it misses most laughs (10 of 50 human "good" moments called good). Whisper drops laughter, so the laughter score is the signal Claude needs; the text adds context and kind.
4. **As a re-ranker it adds little on these labels.** The laughter curve alone has P@10 0.77. Opus re-ranking the whole pool: 0.82 (unl@10 0.07); re-ranking the laughter top 20: 0.78. Both are within noise for 3 sessions, and the labels only reward laughter. Haiku makes rankings worse (0.57 pool).
5. **Per-kind candidates rarely become highlights.** Of the 129 new candidates, Opus rates 8 good (Haiku 24, Sonnet 4). Kind labels on the good picks: mostly funny, then fail_chaos; hype and story_quote are rare. Without human labels for these kinds this is only a first impression, and frames would likely matter most for hype and chaos.
6. **Cost is negligible:** per audio hour Opus $0.20, Sonnet $0.10, Haiku $0.01 (about 16 k input tokens per audio hour at this pool density), plus 17 s of GPU transcription. Frames would add to this; not measured.

## Caveats

One labeller, 3 sessions, 2 games, laughter-oriented labels; no frames or markers; Claude saw the laughter score, so part of the agreement on laughs is that score. A future labelled set must keep its videos and timelines (copy them out of Steam's rotation) if frames and markers are to be judged.

---

# Claude as judge: results

3 sessions, 5.00 h audio. Labels: committed M14 ratings (laughter-oriented).

## Agreement with the human labels

| Run | model | cond | n | acc | κ 3-class | κ linear-weighted | acc good-vs-rest | κ good-vs-rest |
|---|---|---|---|---|---|---|---|---|
| `sonnet-full` | sonnet | full | 141 | 0.55 | 0.32 | 0.45 | 0.78 | 0.46 |
| `sonnet-text` | sonnet | text | 141 | 0.56 | 0.31 | 0.42 | 0.70 | 0.20 |
| `opus-full` | opus | full | 141 | 0.67 | 0.51 | 0.63 | 0.81 | 0.55 |
| `haiku-full` | haiku | full | 141 | 0.59 | 0.39 | 0.50 | 0.83 | 0.62 |

Confusion (rows human, columns Claude: good / meh / bad):

- `sonnet-full`: good: 23/23/4; meh: 2/9/11; bad: 2/22/45
- `sonnet-text`: good: 10/31/9; meh: 2/10/10; bad: 1/9/59
- `opus-full`: good: 28/22/0; meh: 3/14/5; bad: 2/14/53
- `haiku-full`: good: 36/10/4; meh: 5/12/5; bad: 5/29/35

## Ranking (P@10, mean over sessions; labels = human)

`laugh` = laughter curve alone (kind_laugh regions). `rerank@N` = the laughter top N re-ordered by Claude (rating, then score). `pool` = every pool candidate ordered by Claude (unl@10 = share of its top 10 without a human label).

| Run | laugh | rerank@20 | rerank@30 | pool | pool unl@10 |
|---|---|---|---|---|---|
| `sonnet-full` | 0.77 | 0.75 | 0.72 | 0.78 | 0.10 |
| `sonnet-text` | 0.77 | 0.72 | 0.60 | 0.65 | 0.20 |
| `opus-full` | 0.77 | 0.78 | 0.72 | 0.82 | 0.07 |
| `haiku-full` | 0.77 | 0.67 | 0.62 | 0.57 | 0.23 |

## Claude's labels as ground truth

P@10 per detector, scored once with the human labels and once with Claude's ratings of the same candidates (labelled pool only, so both see the same moments).

| Detector | human | `sonnet-full` | `sonnet-text` | `opus-full` | `haiku-full` |
|---|---|---|---|---|---|
| `kind_laugh` | 0.77 | 0.72 | 0.42 | 0.75 | 0.70 |
| `kind_hype` | 0.50 | 0.45 | 0.28 | 0.47 | 0.48 |
| `kind_chaos` | 0.07 | 0.05 | 0.05 | 0.05 | 0.08 |
| `loud` | 0.35 | 0.25 | 0.28 | 0.38 | 0.45 |

## Kinds and the widened pool

Ratings by candidate source (`labelled` = M14 pool; `kind_*` = new candidates from per-kind curves, no human label), and the kinds Claude gave its good picks.

- `sonnet-full` good/meh/bad by source: kind_chaos: 1/21/23; kind_hype: 2/12/31; kind_laugh: 1/16/22; labelled: 27/55/62
  - good picks by kind: kind_chaos:fail_chaos 1, kind_hype:funny 2, kind_laugh:funny 1, lab:fail_chaos 5, lab:funny 20, lab:hype 1, lab:story_quote 1
- `sonnet-text` good/meh/bad by source: kind_chaos: 0/12/33; kind_hype: 4/12/29; kind_laugh: 0/13/26; labelled: 13/50/81
  - good picks by kind: kind_hype:fail_chaos 1, kind_hype:funny 3, lab:fail_chaos 7, lab:funny 3, lab:hype 2, lab:story_quote 1
- `opus-full` good/meh/bad by source: kind_chaos: 2/17/26; kind_hype: 2/19/24; kind_laugh: 4/21/14; labelled: 33/50/61
  - good picks by kind: kind_chaos:fail_chaos 1, kind_chaos:funny 1, kind_hype:fail_chaos 1, kind_hype:story_quote 1, kind_laugh:fail_chaos 2, kind_laugh:funny 1, kind_laugh:hype 1, lab:fail_chaos 11, lab:funny 21, lab:hype 1
- `haiku-full` good/meh/bad by source: kind_chaos: 5/25/15; kind_hype: 8/22/15; kind_laugh: 11/18/10; labelled: 46/52/46
  - good picks by kind: kind_chaos:fail_chaos 4, kind_chaos:hype 1, kind_hype:fail_chaos 3, kind_hype:funny 3, kind_hype:hype 2, kind_laugh:fail_chaos 2, kind_laugh:funny 8, kind_laugh:story_quote 1, lab:fail_chaos 8, lab:funny 30, lab:hype 4, lab:story_quote 4

## Cost

| Run | model | $ total | $ per audio h | input tok | output tok |
|---|---|---|---|---|---|
| `sonnet-full` | sonnet | 0.48 | 0.10 | 82063 | 15645 |
| `sonnet-text` | sonnet | 0.40 | 0.08 | 64421 | 14237 |
| `opus-full` | opus | 1.00 | 0.20 | 82002 | 17352 |
| `haiku-full` | haiku | 0.03 | 0.01 | 82332 | 35787 |

Transcription (faster-whisper large-v3, fp16, RTX 4080, batched + VAD): 84 s for 5.00 h = 17 s per audio hour.
