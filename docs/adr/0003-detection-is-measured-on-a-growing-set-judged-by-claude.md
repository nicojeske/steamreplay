# Detection is measured on a growing set of eval snapshots, rated by a Claude judge

There is no fixed, hand-labelled test set. With a dev-only setting on, each gather run keeps an eval snapshot of its recording (sound, markers, transcript, detector results and the judge's ratings, without the picture), so the evaluation set grows from normal use and outlives Steam's rotation. A pinned Claude judge rates the candidates. A detection change ships on pooled recall per highlight kind (top 30 candidates per audio hour), measured in a paired run of old against new detector on the current set with the same judge version. The 3 hand-labelled M14 sessions remain a laughter regression check. The judge itself is checked against human choices that cost no labelling: the team's Fireshare clips as positives, highlights rejected in the app as negatives. We accept a weak start: early changes ship on little evidence, and the gate tightens as snapshots accumulate.

## Considered Options

- **A fixed 8–10 h eval set copied out of Steam and labelled**: comparable over time, but the manual copying and labelling was more effort than the dev would sustain.
- **Human labels only**: most trustworthy, but covers laughter only and needs ongoing labelling.
- **Team Fireshare clips as the detector metric**: free and covers every kind, but the clips can't be located in recordings (their recordings are gone and uploads don't record their source), so they only calibrate the judge.
- **Frames in the eval dossier**: dropped. Keeping frames after Steam deletes the video costs disk space, and their value wasn't evident.

## Consequences

Numbers from different runs aren't comparable, because the set changes; only paired runs count. Judge ratings are cached per candidate and judge version, so a judge change means re-rating the set and passing the judge gate first. Evaluation measures the operator's dossier without frames, so what frames add to gathering stays unmeasured.
