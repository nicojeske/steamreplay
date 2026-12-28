//! Silero VAD speech timestamps, streamed: faster-whisper 1.2.1's `get_speech_timestamps` with
//! `max_speech_duration_s = 30` and `min_silence_duration_ms = 160` (the reference's options),
//! fed frame by frame so the audio never has to be in memory at once. Positions are samples at
//! 16 kHz from the start of the stream.

use std::path::Path;

use ort::session::Session;
use ort::value::TensorRef;

use super::runtime::{model_err, session};
use crate::error::AppResult;

/// Samples per VAD frame.
pub(super) const WINDOW: usize = 512;
/// Samples of the previous frame the model sees in front of each frame.
const CONTEXT: usize = 64;
const STATE: usize = 128;
const THRESHOLD: f32 = 0.5;
/// `max(threshold - 0.15, 0.01)`.
const NEG_THRESHOLD: f32 = 0.35;
/// 400 ms.
const SPEECH_PAD: i64 = 6400;
/// 160 ms.
const MIN_SILENCE: i64 = 2560;
/// 98 ms.
const MIN_SILENCE_AT_MAX_SPEECH: i64 = 1568;
/// 30 s minus a frame and both pads.
const MAX_SPEECH: i64 = 16_000 * 30 - WINDOW as i64 - 2 * SPEECH_PAD;

/// A stretch of speech `[start, end)` in samples.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Speech {
    pub start: i64,
    pub end: i64,
}

/// `get_speech_timestamps`' loop over the frame probabilities, unpadded stamps out. 0 means
/// "unset" for `temp_end`, `prev_end` and `next_start`, as in the Python.
#[derive(Default)]
struct Machine {
    triggered: bool,
    temp_end: i64,
    prev_end: i64,
    next_start: i64,
    start: Option<i64>,
}

impl Machine {
    fn step(&mut self, pos: i64, p: f32, out: &mut Vec<Speech>) {
        if p >= THRESHOLD && self.temp_end != 0 {
            self.temp_end = 0;
            if self.next_start < self.prev_end {
                self.next_start = pos;
            }
        }
        if p >= THRESHOLD && !self.triggered {
            self.triggered = true;
            self.start = Some(pos);
            return;
        }
        if let (true, Some(start)) = (self.triggered, self.start)
            && pos - start > MAX_SPEECH
        {
            if self.prev_end != 0 {
                out.push(Speech { start, end: self.prev_end });
                self.start = None;
                if self.next_start < self.prev_end {
                    self.triggered = false;
                } else {
                    self.start = Some(self.next_start);
                }
                (self.prev_end, self.next_start, self.temp_end) = (0, 0, 0);
            } else {
                out.push(Speech { start, end: pos });
                self.start = None;
                (self.prev_end, self.next_start, self.temp_end) = (0, 0, 0);
                self.triggered = false;
                return;
            }
        }
        if p < NEG_THRESHOLD && self.triggered {
            if self.temp_end == 0 {
                self.temp_end = pos;
            }
            if pos - self.temp_end > MIN_SILENCE_AT_MAX_SPEECH {
                self.prev_end = self.temp_end;
            }
            if pos - self.temp_end < MIN_SILENCE {
                return;
            }
            if let Some(start) = self.start.take()
                && self.temp_end - start > 0
            {
                out.push(Speech { start, end: self.temp_end });
            }
            (self.prev_end, self.next_start, self.temp_end) = (0, 0, 0);
            self.triggered = false;
        }
    }

    fn finish(&mut self, len: i64, out: &mut Vec<Speech>) {
        if let Some(start) = self.start.take()
            && len - start > 0
        {
            out.push(Speech { start, end: len });
        }
    }
}

/// The padding pass, streamed: a stamp is final once the next one starts (they split the silence
/// between them when it is under two pads) or once the silence after it is two pads long.
#[derive(Default)]
struct Padder {
    /// The last stamp, its start padded, its end not yet.
    last: Option<Speech>,
    /// Where the first stamp can start at the earliest.
    floor: i64,
}

impl Padder {
    fn push(&mut self, mut next: Speech, out: &mut Vec<Speech>) {
        match self.last.take() {
            Some(mut last) => {
                let silence = next.start - last.end;
                if silence < 2 * SPEECH_PAD {
                    last.end += silence / 2;
                    next.start = (next.start - silence / 2).max(0);
                } else {
                    last.end += SPEECH_PAD;
                    next.start = (next.start - SPEECH_PAD).max(0);
                }
                out.push(last);
            }
            None => next.start = (next.start - SPEECH_PAD).max(self.floor),
        }
        self.last = Some(next);
    }

    /// No stamp can start before `pos`: once that is two pads after the last stamp, it is final.
    fn settle(&mut self, pos: i64, out: &mut Vec<Speech>) {
        if let Some(mut last) = self.last
            && pos - last.end >= 2 * SPEECH_PAD
        {
            last.end += SPEECH_PAD;
            out.push(last);
            self.last = None;
        }
    }

    fn finish(&mut self, len: i64, out: &mut Vec<Speech>) {
        if let Some(mut last) = self.last.take() {
            last.end = (last.end + SPEECH_PAD).min(len);
            out.push(last);
        }
    }
}

pub(super) struct Vad {
    session: Session,
    h: Vec<f32>,
    c: Vec<f32>,
    /// The last samples of the previous frame.
    context: [f32; CONTEXT],
    /// Frames from the start of the recording to the next one to run.
    frames: i64,
    /// Before this sample the model only listens, to be in the state it has after longer footage.
    speech_from: i64,
    machine: Machine,
    padder: Padder,
    rows: Vec<f32>,
    raw: Vec<Speech>,
}

impl Vad {
    /// For a stream that starts at frame `first_frame` of the recording and whose stamps start at sample
    /// `speech_from` or later: 0 and 0 for all of it.
    pub fn load(path: &Path, first_frame: i64, speech_from: i64) -> AppResult<Self> {
        Ok(Self {
            session: session(path, 1)?,
            h: vec![0.0; STATE],
            c: vec![0.0; STATE],
            context: [0.0; CONTEXT],
            frames: first_frame,
            speech_from,
            machine: Machine::default(),
            padder: Padder { last: None, floor: speech_from },
            rows: Vec::new(),
            raw: Vec::new(),
        })
    }

    /// Runs whole frames (`samples.len()` a multiple of [`WINDOW`]); finished stamps go to `out`.
    pub fn push(&mut self, samples: &[f32], out: &mut Vec<Speech>) -> AppResult<()> {
        debug_assert_eq!(samples.len() % WINDOW, 0);
        let n = samples.len() / WINDOW;
        if n == 0 {
            return Ok(());
        }
        self.rows.clear();
        for frame in samples.as_chunks::<WINDOW>().0 {
            self.rows.extend_from_slice(&self.context);
            self.rows.extend_from_slice(frame);
            self.context.copy_from_slice(&frame[WINDOW - CONTEXT..]);
        }
        let probs = self.probs(n)?;
        for p in probs {
            let pos = self.frames * WINDOW as i64;
            self.frames += 1;
            if pos < self.speech_from {
                continue;
            }
            self.raw.clear();
            self.machine.step(pos, p, &mut self.raw);
            for &s in &self.raw {
                self.padder.push(s, out);
            }
            if !self.machine.triggered {
                self.padder.settle(self.frames * WINDOW as i64, out);
            }
        }
        Ok(())
    }

    /// The end of the stream: `tail` (under a frame) is padded to a frame as in the Python (a
    /// whole zero frame when there is no tail), then the last stamps are finished. `len` is the
    /// stream's length.
    pub fn finish(&mut self, tail: &[f32], len: i64, out: &mut Vec<Speech>) -> AppResult<()> {
        let mut last = tail.to_vec();
        last.resize(WINDOW, 0.0);
        // faster-whisper zeroes the last frame's own tail through a numpy view.
        last[WINDOW - CONTEXT..].fill(0.0);
        self.push(&last, out)?;
        self.raw.clear();
        self.machine.finish(len, &mut self.raw);
        for &s in &self.raw {
            self.padder.push(s, out);
        }
        self.padder.finish(len, out);
        Ok(())
    }

    /// The first sample a stamp not yet in `out` can include: older samples may be dropped.
    pub fn keep_from(&self) -> i64 {
        let next = self.frames * WINDOW as i64 - SPEECH_PAD;
        let speech = self.machine.start.map_or(next, |s| s - SPEECH_PAD);
        let last = self.padder.last.map_or(next, |s| s.start);
        next.min(speech).min(last).max(0)
    }

    fn probs(&mut self, n: usize) -> AppResult<Vec<f32>> {
        let err = model_err("VAD");
        let input = TensorRef::from_array_view(([n, CONTEXT + WINDOW], &self.rows[..])).map_err(&err)?;
        let h = TensorRef::from_array_view(([1usize, 1, STATE], &self.h[..])).map_err(&err)?;
        let c = TensorRef::from_array_view(([1usize, 1, STATE], &self.c[..])).map_err(&err)?;
        let outputs = self.session.run(ort::inputs!["input" => input, "h" => h, "c" => c]).map_err(&err)?;
        let probs = outputs["speech_probs"].try_extract_tensor::<f32>().map_err(&err)?.1.to_vec();
        let hn = outputs["hn"].try_extract_tensor::<f32>().map_err(&err)?.1.to_vec();
        let cn = outputs["cn"].try_extract_tensor::<f32>().map_err(&err)?.1.to_vec();
        drop(outputs);
        (self.h, self.c) = (hn, cn);
        Ok(probs)
    }
}
