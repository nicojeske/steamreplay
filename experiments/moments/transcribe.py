"""German transcripts of the voice chat (wayfinder ticket "Can Claude rate moments…", setup from the
German-transcription research: faster-whisper large-v3 + Silero VAD + word timestamps).

  LD_LIBRARY_PATH=$(uv run python -c 'import nvidia.cublas.lib as a, nvidia.cudnn.lib as b; print(a.__path__[0]+":"+b.__path__[0])') \
    uv run python transcribe.py [--model large-v3] [stems…]

Writes out/<stem>/transcript.<model>.json: segments with start/end/text and words.
"""

from __future__ import annotations

import argparse
import json

from common import OUT, Timer, load_audio, sessions


def main(model_name: str, stems: list[str]) -> None:
    from faster_whisper import BatchedInferencePipeline, WhisperModel

    model = WhisperModel(model_name, device="cuda", compute_type="float16")
    pipe = BatchedInferencePipeline(model)
    tag = model_name.split("/")[-1]
    for stem in stems:
        x = load_audio(stem, 16000)
        segs = []
        with Timer() as t:
            it, info = pipe.transcribe(
                x,
                language="de",
                batch_size=16,
                vad_filter=True,
                word_timestamps=True,
                condition_on_previous_text=False,
            )
            for s in it:
                segs.append(
                    {
                        "start": round(s.start, 2),
                        "end": round(s.end, 2),
                        "text": s.text.strip(),
                        "noSpeechProb": round(s.no_speech_prob, 3),
                        "avgLogprob": round(s.avg_logprob, 3),
                        "words": [[round(w.start, 2), round(w.end, 2), w.word.strip()] for w in (s.words or [])],
                    }
                )
        d = OUT / stem
        d.mkdir(parents=True, exist_ok=True)
        audio_s = len(x) / 16000
        (d / f"transcript.{tag}.json").write_text(
            json.dumps({"model": model_name, "runtimeS": t.s, "audioS": audio_s, "segments": segs}, ensure_ascii=False, indent=0)
        )
        words = sum(len(s["words"]) for s in segs)
        print(f"{stem}: {len(segs)} segments, {words} words, {t.s:.0f} s for {audio_s / 3600:.2f} h", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="large-v3")
    ap.add_argument("stems", nargs="*")
    a = ap.parse_args()
    main(a.model, a.stems or sessions())
