//! Audio extraction: Steam's AAC chunks → mono 8 kHz f32 → 10 ms min/max/RMS bins.
//!
//! ffmpeg's DASH demuxer returned only 3 of 6 s for a saved clip, so we never give it
//! `session.mpd`. Instead, each gap-free run of chunks is piped into ffmpeg's stdin as
//! `init-stream1.m4s` + `chunk-stream1-N.m4s`… (plain fragmented MP4). This also handles pruning
//! after the manifest was written, and needs no long `concat:` command line (Windows limit).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use specta::Type;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::ChildStdout;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::chunks::{AUDIO_INIT, VIDEO_INIT, audio_chunk, probe_start, stream_chunk, stream_init, video_chunk};
use super::ffmpeg::{self, FfmpegPaths, ProgressFn};
use super::listen::Listen;
use crate::error::{AppError, AppResult};
use crate::steam::recordings::ChunkInventory;

pub const SAMPLE_RATE: u32 = 8000;
pub const BIN_MS: u16 = 10;
/// 80 samples = 10 ms.
pub const SAMPLES_PER_BIN: usize = (SAMPLE_RATE as usize) * (BIN_MS as usize) / 1000;
pub const BINS_PER_S: f64 = 1000.0 / BIN_MS as f64;

/// The stream of the Mix, which the waveform shows.
const MIX: u8 = 1;

/// `[min, max, rms]` of one bin.
pub type Bin = [f32; 3];

/// Consecutive chunk numbers whose audio file exists.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub first: u32,
    pub last: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    #[specta(type = specta_typescript::Number)]
    pub start_s: f64,
    #[specta(type = specta_typescript::Number)]
    pub end_s: f64,
}

/// Gap-free runs of the Mix inside `[inv.first, inv.last]`. A missing video or audio chunk ends a run.
pub fn plan_runs(dir: &Path, inv: &ChunkInventory) -> Vec<Run> {
    plan_runs_of(dir, inv, Listen::Mix)
}

/// Like [`plan_runs`] for another sound: a chunk missing in any of its streams ends a run.
fn plan_runs_of(dir: &Path, inv: &ChunkInventory, listen: Listen) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    if inv.count == 0 {
        return runs;
    }
    for n in inv.first..=inv.last {
        let there = |&stream: &u8| dir.join(stream_chunk(stream, n)).is_file();
        if inv.missing.binary_search(&n).is_ok() || !listen.streams().iter().all(there) {
            continue;
        }
        match runs.last_mut() {
            Some(r) if r.last + 1 == n => r.last = n,
            _ => runs.push(Run { first: n, last: n }),
        }
    }
    runs
}

/// The parts of `[inv.first, inv.last]` not covered by `runs`, in video time.
pub fn gaps(runs: &[Run], inv: &ChunkInventory, segment_s: f64) -> Vec<Gap> {
    let mut out = Vec::new();
    if inv.count == 0 {
        return out;
    }
    let t = |n: u32| f64::from(n - inv.first) * segment_s;
    let mut next = inv.first;
    for r in runs {
        if r.first > next {
            out.push(Gap { start_s: t(next), end_s: t(r.first) });
        }
        next = r.last + 1;
    }
    if next <= inv.last {
        out.push(Gap { start_s: t(next), end_s: t(inv.last + 1) });
    }
    out
}

/// Number of level-0 bins for the chunk range of the inventory.
pub fn total_bins(inv: &ChunkInventory, segment_s: f64) -> usize {
    if inv.count == 0 { 0 } else { (f64::from(inv.last - inv.first + 1) * segment_s * BINS_PER_S).round() as usize }
}

/// Folds a stream of samples into bins.
#[derive(Default)]
pub struct Binner {
    pub bins: Vec<Bin>,
    min: f32,
    max: f32,
    sum_sq: f64,
    n: usize,
}

impl Binner {
    pub fn push(&mut self, s: f32) {
        if self.n == 0 {
            self.min = s;
            self.max = s;
        } else {
            self.min = self.min.min(s);
            self.max = self.max.max(s);
        }
        self.sum_sq += f64::from(s) * f64::from(s);
        self.n += 1;
        if self.n == SAMPLES_PER_BIN {
            self.flush();
        }
    }

    fn flush(&mut self) {
        let rms = (self.sum_sq / self.n as f64).sqrt() as f32;
        self.bins.push([self.min, self.max, rms]);
        self.sum_sq = 0.0;
        self.n = 0;
    }

    /// Keeps a last partial bin; it still counts as 10 ms.
    pub fn finish(mut self) -> Vec<Bin> {
        if self.n > 0 {
            self.flush();
        }
        self.bins
    }
}

/// Where `decode_run` puts the samples: bins for the waveform, or the samples themselves.
pub trait Sink: Default + Send + 'static {
    type Out: Send + 'static;
    fn push(&mut self, s: f32);
    fn finish(self) -> Self::Out;
}

impl Sink for Binner {
    type Out = Vec<Bin>;
    fn push(&mut self, s: f32) {
        Binner::push(self, s);
    }
    fn finish(self) -> Vec<Bin> {
        Binner::finish(self)
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct RawSamples(Vec<f32>);

#[cfg(test)]
impl Sink for RawSamples {
    type Out = Vec<f32>;
    fn push(&mut self, s: f32) {
        self.0.push(s);
    }
    fn finish(self) -> Vec<f32> {
        self.0
    }
}

/// Reads ffmpeg's f32le output into a sink.
async fn read_into<S: Sink>(mut stdout: ChildStdout) -> std::io::Result<S::Out> {
    let mut sink = S::default();
    let mut buf = vec![0u8; 1 << 16];
    let mut carry = 0usize;
    loop {
        let n = stdout.read(&mut buf[carry..]).await?;
        if n == 0 {
            break;
        }
        let len = carry + n;
        let whole = len - len % 4;
        for b in buf[..whole].as_chunks::<4>().0 {
            sink.push(f32::from_le_bytes(*b));
        }
        buf.copy_within(whole..len, 0);
        carry = len - whole;
    }
    Ok(sink.finish())
}

/// What [`stream_placed`] sends: where the next run starts, then its samples in blocks.
#[derive(Debug)]
pub enum Block {
    /// The next samples start at this index (samples from video time 0; can be negative).
    Run(i64),
    Samples(Vec<f32>),
}

/// Reads ffmpeg's f32le output into blocks on `tx`. Waits while the receiver is busy.
async fn read_to_channel(mut stdout: ChildStdout, tx: mpsc::Sender<Block>) -> std::io::Result<()> {
    let mut buf = vec![0u8; 1 << 16];
    let mut carry = 0usize;
    loop {
        let n = stdout.read(&mut buf[carry..]).await?;
        if n == 0 {
            return Ok(());
        }
        let len = carry + n;
        let whole = len - len % 4;
        let block = buf[..whole].as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        if tx.send(Block::Samples(block)).await.is_err() {
            return Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "the receiver stopped"));
        }
        buf.copy_within(whole..len, 0);
        carry = len - whole;
    }
}

/// Decodes one run of stream `stream` to mono at `rate`, through the ffmpeg audio `filter` if any; `read` consumes
/// ffmpeg's stdout. `written` counts bytes fed
/// to ffmpeg for progress.
#[allow(clippy::too_many_arguments)]
async fn decode_run<R: Send + 'static>(
    paths: &FfmpegPaths,
    dir: &Path,
    stream: u8,
    run: &Run,
    rate: u32,
    written: Arc<AtomicU64>,
    on_progress: ProgressFn,
    total_bytes: u64,
    cancel: &CancellationToken,
    filter: Option<&str>,
    read: impl FnOnce(ChildStdout) -> JoinHandle<std::io::Result<R>>,
) -> AppResult<R> {
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    cmd.args(["-i", "pipe:0", "-map", "0:a:0", "-vn"]);
    if let Some(f) = filter {
        cmd.args(["-af", f]);
    }
    cmd.args(["-ac", "1", "-ar"])
        .arg(rate.to_string())
        .args(["-f", "f32le", "pipe:1"])
        .stdin(std::process::Stdio::piped());
    let mut child = ffmpeg::spawn(&mut cmd)?;

    let mut stdin = child.stdin.take().expect("stdin is piped");
    let files: Vec<PathBuf> = std::iter::once(stream_init(stream))
        .chain((run.first..=run.last).map(|n| stream_chunk(stream, n)))
        .map(|name| dir.join(name))
        .collect();
    let writer = tokio::spawn(async move {
        let mut last_reported = 0.0;
        for f in files {
            let data = tokio::fs::read(&f).await.map_err(|e| AppError::io(f.display(), e))?;
            if stdin.write_all(&data).await.is_err() {
                break; // ffmpeg exited; its stderr tells why
            }
            let done = written.fetch_add(data.len() as u64, Ordering::Relaxed) + data.len() as u64;
            let fraction = done as f64 / total_bytes.max(1) as f64;
            if fraction - last_reported >= 0.005 {
                last_reported = fraction;
                on_progress(fraction.min(1.0));
            }
        }
        Ok::<_, AppError>(())
    });

    let reader = read(child.stdout.take().expect("stdout is piped"));
    let stderr = ffmpeg::collect_stderr(child.stderr.take().expect("stderr is piped"), None);

    let status = ffmpeg::wait_or_kill(&mut child, cancel).await;
    let write_result = writer.await.map_err(|e| AppError::Io(format!("writer task: {e}").into()))?;
    let status = status?;
    let out = reader
        .await
        .map_err(|e| AppError::Io(format!("reader task: {e}").into()))?
        .map_err(|e| AppError::Ffmpeg(format!("reading ffmpeg output: {e}").into()))?;
    ffmpeg::check_exit(status, stderr, "audio decode").await?;
    write_result?;
    Ok(out)
}

/// Bytes `decode_run` will feed for all runs, for progress.
fn input_bytes(dir: &Path, runs: &[Run]) -> AppResult<u64> {
    let init = dir.join(AUDIO_INIT);
    let init_len = std::fs::metadata(&init).map_err(|e| AppError::io(init.display(), e))?.len();
    Ok(runs
        .iter()
        .flat_map(|r| r.first..=r.last)
        .map(|n| std::fs::metadata(dir.join(audio_chunk(n))).map_or(0, |m| m.len()))
        .sum::<u64>()
        + init_len * runs.len() as u64)
}

/// Video-time start of each run of audio stream `stream`.
///
/// Video time 0 is the start of the first video chunk. The audio track starts a bit later
/// (0.358 s in the sample session); raw f32 output drops that, so each run is placed by its own
/// probed start time. Falls back to the nominal chunk time when probing fails.
async fn run_starts(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    stream: u8,
    runs: &[Run],
    segment_s: f64,
    cancel: &CancellationToken,
) -> AppResult<Vec<f64>> {
    let video_start = match probe_start(paths, dir, VIDEO_INIT, &video_chunk(inv.first), cancel).await {
        Err(AppError::Cancelled) => return Err(AppError::Cancelled),
        Err(e) => {
            log::warn!("probing video start: {}; assuming audio and video start together", e.full());
            None
        }
        Ok(t) => Some(t),
    };
    let mut out = Vec::with_capacity(runs.len());
    for run in runs {
        let nominal = f64::from(run.first - inv.first) * segment_s;
        out.push(match video_start {
            Some(v0) => {
                match probe_start(paths, dir, &stream_init(stream), &stream_chunk(stream, run.first), cancel).await {
                    Ok(a) => a - v0,
                    Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                    Err(e) => {
                        log::warn!("probing audio start of chunk {}: {}", run.first, e.full());
                        nominal
                    }
                }
            }
            None => nominal,
        });
    }
    Ok(out)
}

/// Decodes every run at `rate` and copies the output into a buffer of `total` items that starts
/// at video time 0. `per_s` items make one second. Missing chunks stay `T::default()`.
#[allow(clippy::too_many_arguments)]
async fn decode_placed<S: Sink<Out = Vec<T>>, T: Copy + Default + Send + 'static>(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    rate: u32,
    (total, per_s): (usize, f64),
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<(Vec<T>, Vec<Run>)> {
    let runs = plan_runs(dir, inv);
    if runs.is_empty() {
        return Err(AppError::NotFound(format!("no audio chunks in {}", dir.display())));
    }
    let total_bytes = input_bytes(dir, &runs)?;
    let starts = run_starts(paths, dir, inv, MIX, &runs, segment_s, cancel).await?;
    let written = Arc::new(AtomicU64::new(0));
    let mut out = vec![T::default(); total];
    for (run, start_s) in runs.iter().zip(starts) {
        let items = decode_run(
            paths,
            dir,
            MIX,
            run,
            rate,
            written.clone(),
            on_progress.clone(),
            total_bytes,
            cancel,
            None,
            |out| tokio::spawn(read_into::<S>(out)),
        )
        .await?;
        let offset = (start_s * per_s).round() as i64;
        log::info!("audio run {}–{}: {} items at {offset}", run.first, run.last, items.len());
        for (i, b) in items.into_iter().enumerate() {
            let at = offset + i as i64;
            if (0..total as i64).contains(&at) {
                out[at as usize] = b;
            }
        }
    }
    on_progress(1.0);
    Ok((out, runs))
}

/// Like [`decode_placed`], but for the sound `listen`, and sends the samples to `tx` instead of collecting them: a
/// [`Block::Run`] with each run's start index (samples at `rate` from video time 0), then its
/// samples, through the ffmpeg audio `filter` if any. Memory stays small however long the session is. The receiver must keep reading until
/// `tx` is dropped, or cancel `cancel` (ffmpeg then gets killed). A sound of several streams is
/// their samples added up; the `filter` runs before that, so it has to be linear.
#[allow(clippy::too_many_arguments)]
pub async fn stream_placed(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    listen: Listen,
    rate: u32,
    filter: Option<&str>,
    tx: &mpsc::Sender<Block>,
    cancel: &CancellationToken,
) -> AppResult<()> {
    let runs = plan_runs_of(dir, inv, listen);
    if runs.is_empty() {
        return Err(AppError::NotFound(format!("no audio chunks in {}", dir.display())));
    }
    let mut starts = Vec::new();
    for &stream in listen.streams() {
        starts.push(run_starts(paths, dir, inv, stream, &runs, segment_s, cancel).await?);
    }
    let decode = async |stream: u8, run: &Run, tx: mpsc::Sender<Block>, cancel: &CancellationToken| {
        let written = Arc::new(AtomicU64::new(0));
        decode_run(paths, dir, stream, run, rate, written, Arc::new(|_| {}), 1, cancel, filter, |out| {
            tokio::spawn(read_to_channel(out, tx))
        })
        .await
    };
    for (i, run) in runs.iter().enumerate() {
        let at = |stream: usize| (starts[stream][i] * f64::from(rate)).round() as i64;
        match *listen.streams() {
            [stream] => {
                tx.send(Block::Run(at(0))).await.map_err(|_| AppError::Cancelled)?;
                decode(stream, run, tx.clone(), cancel).await?;
            }
            [a, b] => {
                let ((tx_a, rx_a), (tx_b, rx_b)) = (mpsc::channel(16), mpsc::channel(16));
                // One that fails stops the other.
                let both = cancel.child_token();
                let one = async |stream, tx| decode(stream, run, tx, &both).await.inspect_err(|_| both.cancel());
                let (a, b, added) = tokio::join!(one(a, tx_a), one(b, tx_b), add_up((at(0), rx_a), (at(1), rx_b), tx));
                match (a, b) {
                    (Err(AppError::Cancelled), Err(e)) | (Err(e), _) | (_, Err(e)) => return Err(e),
                    _ => added?,
                }
            }
            _ => unreachable!("a sound has one or two streams"),
        }
    }
    Ok(())
}

/// Sends the sum of two streams of samples as one run. Each starts at its own index; where only one of them
/// has sound, that one is all there is.
async fn add_up(
    a: (i64, mpsc::Receiver<Block>),
    b: (i64, mpsc::Receiver<Block>),
    tx: &mpsc::Sender<Block>,
) -> AppResult<()> {
    let start = a.0.min(b.0);
    tx.send(Block::Run(start)).await.map_err(|_| AppError::Cancelled)?;
    let ((lead_a, mut rx_a), (lead_b, mut rx_b)) = (((a.0 - start) as usize, a.1), ((b.0 - start) as usize, b.1));
    let (mut a, mut b) = (vec![0f32; lead_a], vec![0f32; lead_b]);
    let (mut more_a, mut more_b) = (true, true);
    while more_a || more_b || !a.is_empty() || !b.is_empty() {
        if more_a && a.is_empty() {
            more_a = receive(&mut rx_a, &mut a).await;
        } else if more_b && b.is_empty() {
            more_b = receive(&mut rx_b, &mut b).await;
        } else {
            // One that is still empty here has ended.
            let n = if a.is_empty() || b.is_empty() { a.len().max(b.len()) } else { a.len().min(b.len()) };
            let mut sum: Vec<f32> = a.drain(..n.min(a.len())).collect();
            sum.resize(n, 0.0);
            for (s, v) in sum.iter_mut().zip(b.drain(..n.min(b.len()))) {
                *s += v;
            }
            tx.send(Block::Samples(sum)).await.map_err(|_| AppError::Cancelled)?;
        }
    }
    Ok(())
}

/// Appends the next samples to `buf`; `false` once there are none.
async fn receive(rx: &mut mpsc::Receiver<Block>, buf: &mut Vec<f32>) -> bool {
    match rx.recv().await {
        Some(Block::Samples(v)) => buf.extend(v),
        Some(Block::Run(_)) => {}
        None => return false,
    }
    true
}

/// Number of samples at `rate` for the chunk range of the inventory (the length [`stream_placed`]
/// and [`extract_samples`] cover).
pub fn total_samples(inv: &ChunkInventory, segment_s: f64, rate: u32) -> usize {
    if inv.count == 0 {
        0
    } else {
        (f64::from(inv.last - inv.first + 1) * segment_s * f64::from(rate)).round() as usize
    }
}

/// Decodes all audio of the inventory into level-0 bins that start at video time 0.
/// Missing chunks become silent (zero) bins.
pub async fn extract(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<(Vec<Bin>, Vec<Gap>)> {
    let total = total_bins(inv, segment_s);
    let (bins, runs) =
        decode_placed::<Binner, Bin>(paths, dir, inv, segment_s, SAMPLE_RATE, (total, BINS_PER_S), on_progress, cancel)
            .await?;
    Ok((bins, gaps(&runs, inv, segment_s)))
}

/// Length of a media file in seconds per ffprobe, or `None` if it can't tell.
async fn probe_duration(paths: &FfmpegPaths, file: &Path, cancel: &CancellationToken) -> AppResult<Option<f64>> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-show_entries", "format=duration", "-of", "csv=p=0"]).arg(file);
    match ffmpeg::run(cmd, None, None, cancel).await {
        Ok(out) => Ok(String::from_utf8_lossy(&out).trim().parse().ok().filter(|d: &f64| *d > 0.0)),
        Err(AppError::Cancelled) => Err(AppError::Cancelled),
        Err(e) => {
            log::warn!("probing the length of {}: {}", file.display(), e.full());
            Ok(None)
        }
    }
}

/// Decodes the first audio track of one media file (a Clip) into level-0 bins from its start.
/// Errors when the file has no decodable audio.
pub async fn extract_file(
    paths: &FfmpegPaths,
    file: &Path,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Vec<Bin>> {
    let duration = probe_duration(paths, file, cancel).await?;
    let mut cmd = ffmpeg::ffmpeg_command(paths, duration.is_some());
    cmd.arg("-i")
        .arg(file)
        .args(["-map", "0:a:0", "-vn", "-ac", "1", "-ar"])
        .arg(SAMPLE_RATE.to_string())
        .args(["-f", "f32le", "pipe:1"]);
    let mut child = ffmpeg::spawn(&mut cmd)?;
    let reader = tokio::spawn(read_into::<Binner>(child.stdout.take().expect("stdout is piped")));
    let stderr = ffmpeg::collect_stderr(
        child.stderr.take().expect("stderr is piped"),
        duration.map(|d| (d, on_progress.clone())),
    );
    let status = ffmpeg::wait_or_kill(&mut child, cancel).await?;
    let bins = reader
        .await
        .map_err(|e| AppError::Io(format!("reader task: {e}").into()))?
        .map_err(|e| AppError::Ffmpeg(format!("reading ffmpeg output: {e}").into()))?;
    ffmpeg::check_exit(status, stderr, "audio decode").await?;
    if bins.is_empty() {
        return Err(AppError::Ffmpeg(format!("{} has no audio", file.display()).into()));
    }
    on_progress(1.0);
    Ok(bins)
}

/// What [`excerpt`] returns: samples per second, of two channels in turn, each a little-endian `i16`.
pub const EXCERPT_RATE: u32 = 48_000;

/// The sound of one media file (a Clip) from second `from_s` to `to_s`, as the player's clock counts them: silence
/// stands where the sound track starts later than the video. Shorter than asked for past the end of the sound.
/// The decoder needs a few ms to get going after a jump, so ask for some more on both sides of what has to be exact.
pub async fn excerpt(
    paths: &FfmpegPaths,
    file: &Path,
    from_s: f64,
    to_s: f64,
    cancel: &CancellationToken,
) -> AppResult<Vec<u8>> {
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    cmd.args(["-ss", &format!("{from_s:.6}"), "-t", &format!("{:.6}", (to_s - from_s).max(0.0))])
        .arg("-i")
        .arg(file)
        .args(["-map", "0:a:0", "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "2", "-ar"])
        .arg(EXCERPT_RATE.to_string())
        .args(["-f", "s16le", "pipe:1"]);
    ffmpeg::run(cmd, None, None, cancel).await
}

/// All audio of the inventory as mono samples at `rate`, starting at video time 0, placed
/// exactly like [`extract`]. For the M14 experiment dump (models want 16 or 32 kHz).
#[cfg(test)]
pub async fn extract_samples(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    rate: u32,
    cancel: &CancellationToken,
) -> AppResult<Vec<f32>> {
    let per_s = f64::from(rate);
    let total = total_samples(inv, segment_s, rate);
    let (samples, _) =
        decode_placed::<RawSamples, f32>(paths, dir, inv, segment_s, rate, (total, per_s), Arc::new(|_| {}), cancel)
            .await?;
    Ok(samples)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn binner() {
        let mut b = Binner::default();
        for i in 0..(SAMPLES_PER_BIN + 2) {
            b.push(if i % 2 == 0 { 0.5 } else { -0.5 });
        }
        let bins = b.finish();
        assert_eq!(bins.len(), 2);
        assert_eq!(bins[0], [-0.5, 0.5, 0.5]);
        assert_eq!(bins[1], [-0.5, 0.5, 0.5]); // partial bin is kept
    }

    #[test]
    fn runs_and_gaps() {
        let dir = tempfile::tempdir().unwrap();
        for n in [10, 11, 12, 14, 16, 17] {
            fs::write(dir.path().join(audio_chunk(n)), b"a").unwrap();
        }
        // 13: both missing; 15: video exists, audio missing; 18: audio missing at the end.
        let inv = ChunkInventory { first: 10, last: 18, count: 8, missing: vec![13] };
        let runs = plan_runs(dir.path(), &inv);
        assert_eq!(runs, vec![Run { first: 10, last: 12 }, Run { first: 14, last: 14 }, Run { first: 16, last: 17 }]);
        assert_eq!(
            gaps(&runs, &inv, 3.0),
            vec![
                Gap { start_s: 9.0, end_s: 12.0 },
                Gap { start_s: 15.0, end_s: 18.0 },
                Gap { start_s: 24.0, end_s: 27.0 }
            ]
        );
        assert_eq!(total_bins(&inv, 3.0), 2700);
        assert!(plan_runs(dir.path(), &ChunkInventory::default()).is_empty());
    }

    /// Needs ffmpeg/ffprobe on PATH. Audio-only copy of the 2-chunk sample clip.
    #[tokio::test]
    #[ignore]
    async fn extract_clip_fixture() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/clip_1478500_audio");
        let paths = ffmpeg::locate(None).unwrap();
        let inv = ChunkInventory { first: 1, last: 2, count: 2, missing: vec![] };
        // The fixture has no video chunks, so the video probe fails and runs use nominal times.
        let (bins, gaps) = extract(&paths, &dir, &inv, 3.0, Arc::new(|_| {}), &CancellationToken::new()).await.unwrap();
        assert_eq!(bins.len(), 600);
        assert!(gaps.is_empty());
        let silent_tail = bins.iter().rev().take_while(|b| b[2] == 0.0).count();
        assert!(silent_tail <= 3, "decoded audio should cover ≈6 s, {silent_tail} empty bins at the end");
        assert!(bins.iter().any(|b| b[2] > 1e-4));
    }
}
