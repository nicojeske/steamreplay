//! The transcription pipeline, a port of `experiments/moments/asr_bench.py run parakeet`:
//! Silero VAD speech stamps → chunks of at most 30 s of concatenated speech → Parakeet per chunk →
//! words → times mapped back through the stamps.
//!
//! Streamed so memory stays small however long the recording is: the decoder's placed blocks go
//! through the VAD as they come (gaps and the edges filled with zeros, as in the reference's audio
//! dump), each finished stamp's samples are copied into its chunk at once, and a full chunk goes to
//! the recognizer thread while the VAD reads on. Unlike the reference, a missing chunk of the
//! recording ends a speech chunk and cuts the stamps around it, so no segment spans a gap.

use std::path::{Path, PathBuf};
use std::sync::mpsc as std_mpsc;

use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::parakeet::{FRAME_S, Parakeet};
use super::vad::{Speech, Vad, WINDOW};
use crate::error::{AppError, AppResult};
use crate::media::audio::{self, Block};
use crate::media::ffmpeg::FfmpegPaths;
use crate::media::listen::Listen;
use crate::steam::recordings::ChunkInventory;
use crate::transcript::{Segment, Word};

/// The models run at 16 kHz.
pub const RATE: u32 = 16_000;
/// Speech per chunk: 30 s.
const MAX_CHUNK: usize = 30 * RATE as usize;
/// Chunks under 0.1 s are not recognized.
const MIN_CHUNK: usize = RATE as usize / 10;
/// VAD frames per model call (~16 s).
const VAD_BATCH: usize = 1024;
/// Zeros are fed in blocks of this many samples.
const ZERO_BLOCK: usize = 1 << 14;
/// 10 s. The pieces it finds then start and end up to 0.1 s elsewhere than in one go; more doesn't bring them closer.
const VAD_WARM_UP: i64 = 10 * RATE as i64;

/// The ASR files: the Parakeet folder and the Silero file.
pub struct Files {
    pub parakeet_dir: PathBuf,
    pub vad: PathBuf,
}

/// A piece of speech in the recording (samples from video time 0) that lies in one gap-free
/// `part` of it.
#[derive(Debug, Clone, Copy)]
struct Piece {
    start: i64,
    end: i64,
    part: usize,
}

/// Where to begin in a recording whose start is transcribed already.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Resume {
    /// The first sample from video time 0 that is new, at [`RATE`]. Where a chunk of speech started earlier
    /// ([`Found::chunks`]), so that the chunks from there on are packed as in one go; or in silence.
    pub at: i64,
}

impl Resume {
    /// The first sample to decode: a few seconds earlier, for the VAD to get to know the sound. On the
    /// VAD's grid of frames.
    fn listen_from(self) -> i64 {
        (self.at - VAD_WARM_UP).max(0) / WINDOW as i64 * WINDOW as i64
    }
}

/// What the pipeline makes of a recording.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Found {
    pub segments: Vec<Segment>,
    /// The speech, `[start, end)` in samples from video time 0 at [`RATE`].
    pub speech: Vec<(i64, i64)>,
    /// Where each chunk of speech starts that went to the recognizer as one: at the start of a piece of `speech`.
    pub chunks: Vec<i64>,
}

/// Concatenated pieces of one part, at most [`MAX_CHUNK`] samples, on their way to Parakeet.
struct Chunk {
    /// Samples of all pieces before this chunk's first.
    offset: i64,
    part: usize,
    audio: Vec<f32>,
}

/// A recognized chunk: its tokens' texts with start and end in seconds from the chunk's start.
struct Recognized {
    offset: i64,
    part: usize,
    tokens: Vec<(String, f64, f64)>,
}

/// Placed samples → VAD → pieces → chunks.
struct Feeder<'a> {
    vad: Vad,
    total: i64,
    /// Samples from `base` on, up to `pos`.
    buf: Vec<f32>,
    base: i64,
    pos: i64,
    /// The next sample the VAD reads.
    read: i64,
    /// Incoming samples to drop, where a run starts before the previous one ended.
    skip: usize,
    started: bool,
    /// Missing stretches between runs, `[start, end)`.
    gaps: Vec<(i64, i64)>,
    pieces: Vec<Piece>,
    /// Where each chunk starts.
    chunks: Vec<i64>,
    /// Samples in all pieces so far.
    concat: i64,
    chunk: Option<Chunk>,
    jobs: std_mpsc::SyncSender<Chunk>,
    stamps: Vec<Speech>,
    reported: i64,
    cancel: &'a CancellationToken,
}

impl Feeder<'_> {
    fn run_at(&mut self, at: i64) -> AppResult<()> {
        let at = at.min(self.total);
        if at > self.pos {
            if self.started {
                self.gaps.push((self.pos, at));
            }
            self.zeros(at)?;
        }
        self.started = true;
        self.skip = (self.pos - at).max(0) as usize;
        Ok(())
    }

    fn samples(&mut self, v: &[f32]) -> AppResult<()> {
        let skip = self.skip.min(v.len());
        self.skip -= skip;
        let v = &v[skip..];
        let room = (self.total - self.pos).max(0) as usize;
        let v = &v[..v.len().min(room)];
        self.buf.extend_from_slice(v);
        self.pos += v.len() as i64;
        self.process(false)
    }

    /// Silence up to `to`.
    fn zeros(&mut self, to: i64) -> AppResult<()> {
        while self.pos < to {
            if self.cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let n = ((to - self.pos) as usize).min(ZERO_BLOCK);
            self.buf.resize(self.buf.len() + n, 0.0);
            self.pos += n as i64;
            self.process(false)?;
        }
        Ok(())
    }

    /// Runs the VAD over the buffered whole frames (in batches unless `all`), then takes the
    /// finished stamps' samples and drops what no stamp can need any more.
    fn process(&mut self, all: bool) -> AppResult<()> {
        let min = if all { 1 } else { VAD_BATCH };
        loop {
            let frames = ((self.pos - self.read) as usize / WINDOW).min(VAD_BATCH);
            if frames < min {
                break;
            }
            let at = (self.read - self.base) as usize;
            self.vad.push(&self.buf[at..at + frames * WINDOW], &mut self.stamps)?;
            self.read += (frames * WINDOW) as i64;
            self.take_stamps()?;
        }
        let keep = self.vad.keep_from().min(self.read);
        if keep - self.base >= (4 * ZERO_BLOCK) as i64 {
            self.buf.drain(..(keep - self.base) as usize);
            self.base = keep;
        }
        let pct = self.read * 20 / self.total.max(1);
        if pct > self.reported {
            self.reported = pct;
            log::info!("transcript: {} % of the audio through the VAD", pct * 5);
        }
        Ok(())
    }

    fn finish(mut self) -> AppResult<(Vec<Piece>, Vec<i64>, Option<Chunk>)> {
        self.zeros(self.total)?;
        self.process(true)?;
        let tail = &self.buf[(self.read - self.base) as usize..];
        self.vad.finish(tail, self.total, &mut self.stamps)?;
        self.take_stamps()?;
        Ok((self.pieces, self.chunks, self.chunk))
    }

    /// Cuts the finished stamps at the gaps and adds the pieces to chunks.
    fn take_stamps(&mut self) -> AppResult<()> {
        let mut pieces = Vec::new();
        for s in std::mem::take(&mut self.stamps) {
            let (mut start, end) = (s.start.max(0), s.end.min(self.total));
            for (part, &(gap_start, gap_end)) in self.gaps.iter().enumerate() {
                if gap_end <= start {
                    continue;
                }
                if gap_start >= end {
                    break;
                }
                if gap_start > start {
                    pieces.push(Piece { start, end: gap_start, part });
                }
                start = gap_end;
            }
            if end > start {
                let part = self.gaps.iter().filter(|g| g.1 <= start).count();
                pieces.push(Piece { start, end, part });
            }
        }
        pieces.into_iter().try_for_each(|p| self.add(p))
    }

    fn add(&mut self, p: Piece) -> AppResult<()> {
        let len = (p.end - p.start) as usize;
        if let Some(c) = &self.chunk
            && (c.part != p.part || c.audio.len() + len > MAX_CHUNK)
        {
            let full = self.chunk.take().expect("checked");
            send(&self.jobs, full)?;
        }
        let chunk = self.chunk.get_or_insert_with(|| {
            self.chunks.push(p.start);
            Chunk { offset: self.concat, part: p.part, audio: Vec::with_capacity(MAX_CHUNK) }
        });
        let at = (p.start - self.base) as usize;
        chunk.audio.extend_from_slice(&self.buf[at..at + len]);
        self.pieces.push(p);
        self.concat += len as i64;
        Ok(())
    }
}

/// Hands a chunk to the recognizer; chunks too short to recognize are dropped here.
fn send(jobs: &std_mpsc::SyncSender<Chunk>, chunk: Chunk) -> AppResult<()> {
    if chunk.audio.len() < MIN_CHUNK {
        return Ok(());
    }
    jobs.send(chunk).map_err(|_| AppError::Cancelled)
}

/// Reads the blocks through the VAD into chunks for the recognizer. Returns all pieces and where the
/// chunks start.
fn feed(
    mut rx: mpsc::Receiver<Block>,
    total: usize,
    resume: Resume,
    vad: &Path,
    jobs: std_mpsc::SyncSender<Chunk>,
    cancel: &CancellationToken,
) -> AppResult<(Vec<Piece>, Vec<i64>)> {
    let start = resume.listen_from();
    let mut f = Feeder {
        vad: Vad::load(vad, start / WINDOW as i64, resume.at)?,
        total: total as i64,
        buf: Vec::new(),
        base: start,
        pos: start,
        read: start,
        skip: 0,
        started: false,
        gaps: Vec::new(),
        pieces: Vec::new(),
        chunks: Vec::new(),
        concat: 0,
        chunk: None,
        jobs: jobs.clone(),
        stamps: Vec::new(),
        reported: 0,
        cancel,
    };
    while let Some(block) = rx.blocking_recv() {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        match block {
            Block::Run(at) => f.run_at(at)?,
            Block::Samples(v) => f.samples(&v)?,
        }
    }
    if cancel.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    let (pieces, chunks, last) = f.finish()?;
    if let Some(c) = last {
        send(&jobs, c)?;
    }
    Ok((pieces, chunks))
}

/// Recognizes chunks until the feeder is done. Loads Parakeet with the first chunk.
fn recognize(
    jobs: std_mpsc::Receiver<Chunk>,
    dir: &Path,
    threads: usize,
    cancel: &CancellationToken,
) -> AppResult<Vec<Recognized>> {
    let mut model: Option<Parakeet> = None;
    let mut out = Vec::new();
    let mut speech = 0usize;
    for chunk in jobs {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let model = match &mut model {
            Some(m) => m,
            None => {
                let t = std::time::Instant::now();
                let m = model.insert(Parakeet::load(dir, threads)?);
                log::info!("transcript: Parakeet loaded in {:.1} s", t.elapsed().as_secs_f64());
                m
            }
        };
        let tokens = model.recognize(&chunk.audio)?;
        speech += chunk.audio.len();
        log::debug!("transcript: {:.0} s of speech recognized", speech as f64 / f64::from(RATE));
        let tokens = tokens
            .into_iter()
            .map(|k| (model.vocab[k.id].clone(), FRAME_S * k.start as f64, FRAME_S * k.end as f64))
            .collect();
        out.push(Recognized { offset: chunk.offset, part: chunk.part, tokens });
    }
    Ok(out)
}

/// faster-whisper's `SpeechTimestampsMap` over the pieces: a time in the concatenated speech
/// back to the recording.
struct TimeMap {
    /// Where each piece ends in the concatenated speech, in samples.
    ends: Vec<i64>,
    /// Silence before each piece, in seconds.
    silence: Vec<f64>,
    /// The first and last piece of each part.
    parts: Vec<(usize, usize)>,
}

impl TimeMap {
    fn new(pieces: &[Piece]) -> Self {
        let (mut ends, mut silence, mut parts) = (Vec::new(), Vec::new(), Vec::<(usize, usize)>::new());
        let (mut previous_end, mut silent, mut concat) = (0i64, 0i64, 0i64);
        for (i, p) in pieces.iter().enumerate() {
            silent += p.start - previous_end;
            previous_end = p.end;
            concat += p.end - p.start;
            ends.push(concat);
            silence.push(silent as f64 / f64::from(RATE));
            while parts.len() <= p.part {
                parts.push((i, i));
            }
            parts[p.part].1 = i;
        }
        Self { ends, silence, parts }
    }

    /// `get_original_time`, kept inside the piece's part so no time crosses a gap. The clamp only acts on
    /// a time past its part's last piece (which faster-whisper would push over the gap): an end exactly at
    /// a piece end is found by the exact match first and a start never precedes its chunk, so nothing else moves.
    fn original(&self, t: f64, is_end: bool, part: usize) -> f64 {
        let sample = (t * f64::from(RATE)) as i64;
        let exact = if is_end { self.ends.iter().position(|&e| e == sample) } else { None };
        let i = exact.unwrap_or_else(|| self.ends.partition_point(|&e| e <= sample).min(self.ends.len() - 1));
        let (first, last) = self.parts[part];
        round2(self.silence[i.clamp(first, last)] + t)
    }
}

use crate::media::round_s as round2;

/// A recognized chunk as a segment: a token starting with a space starts a word, others extend
/// the previous one; empty words are dropped. `None` without words.
fn segment(r: &Recognized, map: &TimeMap) -> Option<Segment> {
    let mut words: Vec<(f64, f64, String)> = Vec::new();
    for (token, t0, t1) in &r.tokens {
        match words.last_mut() {
            Some(w) if !token.starts_with(' ') => {
                w.1 = *t1;
                w.2.push_str(token);
            }
            _ => words.push((*t0, *t1, token.trim().to_owned())),
        }
    }
    let offset = r.offset as f64 / f64::from(RATE);
    let words: Vec<Word> = words
        .into_iter()
        .filter(|w| !w.2.is_empty())
        .map(|(a, b, w)| Word::new(map.original(offset + a, false, r.part), map.original(offset + b, true, r.part), w))
        .collect();
    let (first, last) = (words.first()?, words.last()?);
    let text: String = r.tokens.iter().map(|t| t.0.as_str()).collect();
    Some(Segment {
        start_s: first.start_s,
        end_s: last.end_s,
        text: text.trim().to_owned(),
        words,
        ..Default::default()
    })
}

/// The segments and the speech from `resume` on of a stream of `total` placed samples at [`RATE`].
/// Blocking: the VAD runs on this thread, Parakeet on another with `threads` threads.
pub fn transcribe_blocks(
    rx: mpsc::Receiver<Block>,
    total: usize,
    resume: Resume,
    files: &Files,
    threads: usize,
    cancel: &CancellationToken,
) -> AppResult<Found> {
    let (jobs_tx, jobs) = std_mpsc::sync_channel::<Chunk>(2);
    let (fed, recognized) = std::thread::scope(|s| {
        let worker = s.spawn(|| {
            let r = recognize(jobs, &files.parakeet_dir, threads, cancel);
            if r.is_err() {
                cancel.cancel();
            }
            r
        });
        let fed = feed(rx, total, resume, &files.vad, jobs_tx, cancel);
        if fed.is_err() {
            cancel.cancel();
        }
        (fed, worker.join().expect("the ASR worker panicked"))
    });
    let ((pieces, chunks), recognized) = match (fed, recognized) {
        (Ok(p), Ok(r)) => (p, r),
        // A real error beats the `Cancelled` it caused on the other side.
        (Err(e), Err(AppError::Cancelled)) | (Err(AppError::Cancelled), Err(e)) | (Err(e), _) | (_, Err(e)) => {
            return Err(e);
        }
    };
    let map = TimeMap::new(&pieces);
    let segments = recognized.iter().filter_map(|r| segment(r, &map)).collect();
    Ok(Found { segments, speech: pieces.iter().map(|p| (p.start, p.end)).collect(), chunks })
}

/// Decodes the recording's sound `listen` at 16 kHz and transcribes it from `resume` on. `cancel` stops it.
#[allow(clippy::too_many_arguments)]
pub async fn transcribe(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    listen: Listen,
    resume: Resume,
    files: Files,
    threads: usize,
    cancel: &CancellationToken,
) -> AppResult<Found> {
    let total = audio::total_samples(inv, segment_s, RATE);
    let job = cancel.child_token();
    let (tx, rx) = mpsc::channel::<Block>(16);
    let compute = {
        let job = job.clone();
        tokio::task::spawn_blocking(move || transcribe_blocks(rx, total, resume, &files, threads, &job))
    };
    // The sound of a chunk can start up to half a second after its picture.
    let from_s = (resume.listen_from() as f64 / f64::from(RATE) - 0.5).max(0.0);
    let from = inv.first + (from_s / segment_s) as u32;
    let decoded = audio::stream_placed(paths, dir, inv, segment_s, listen, from, RATE, None, &tx, &job).await;
    if decoded.is_err() {
        // Before `tx` goes: the feeder must not take a failed decode for the end of the audio.
        job.cancel();
    }
    drop(tx);
    let done = compute.await.map_err(|e| AppError::Io(format!("transcription task: {e}").into()))?;
    if cancel.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    match (decoded, done) {
        (Err(e), _) | (Ok(()), Err(e)) => Err(e),
        (Ok(()), Ok(r)) => Ok(r),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Parity with the Python reference on its own input: an experiment's 16 kHz float WAV dump
    /// (`experiments/moments/data/<stem>/audio.wav`) through the pipeline, written in
    /// `asr_bench.py`'s format next to its `transcript.parakeet-int8.json` as `transcript.rust.json`.
    /// `STEAMREPLAY_WAV=<audio.wav> cargo test --release -p steamreplay-core --features transcription --lib asr_parity -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn asr_parity() {
        let Ok(wav) = std::env::var("STEAMREPLAY_WAV") else {
            eprintln!("STEAMREPLAY_WAV not set, skipping");
            return;
        };
        let wav = PathBuf::from(wav);
        let (Ok(parakeet_dir), Ok(vad)) = (crate::asr::find_asr_dir(None), crate::asr::find_vad_model(None)) else {
            eprintln!("ASR models missing (run `pnpm fetch-asr-model`), skipping");
            return;
        };
        let bytes = std::fs::read(&wav).unwrap();
        let data = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
        let samples: Vec<f32> = bytes[data..].as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        let total = samples.len();
        let (tx, rx) = mpsc::channel(16);
        let reader = std::thread::spawn(move || {
            tx.blocking_send(Block::Run(0)).unwrap();
            for block in samples.chunks(1 << 14) {
                tx.blocking_send(Block::Samples(block.to_vec())).unwrap();
            }
        });
        let threads = crate::media::laughter::default_threads();
        let t = std::time::Instant::now();
        let files = Files { parakeet_dir, vad };
        let Found { segments, speech, .. } =
            transcribe_blocks(rx, total, Resume::default(), &files, threads, &CancellationToken::new()).unwrap();
        let speech = speech.iter().map(|(a, b)| b - a).sum::<i64>() as f64 / f64::from(RATE);
        let runtime = t.elapsed().as_secs_f64();
        reader.join().unwrap();
        let audio_s = total as f64 / f64::from(RATE);
        let segs: Vec<_> = segments
            .iter()
            .map(|s| serde_json::json!({"start": s.start_s, "end": s.end_s, "text": s.text, "words": s.words}))
            .collect();
        let stem = wav.parent().unwrap().file_name().unwrap();
        let out = wav.parent().unwrap().join("../../out").join(stem).join("transcript.rust.json");
        let json = serde_json::json!({
            "model": "parakeet-rust", "device": "cpu", "runtimeS": runtime, "audioS": audio_s, "segments": segs
        });
        std::fs::write(&out, serde_json::to_string(&json).unwrap()).unwrap();
        let words: usize = segments.iter().map(|s| s.words.len()).sum();
        eprintln!(
            "{}: {words} words in {} segments, {speech:.0} s speech, {runtime:.1} s for {audio_s:.0} s \
             ({:.0} s per audio hour, {threads} threads)",
            out.display(),
            segments.len(),
            runtime * 3600.0 / audio_s
        );
    }
}
