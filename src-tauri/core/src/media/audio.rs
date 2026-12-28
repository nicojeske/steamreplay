//! Audio extraction: Steam's AAC chunks → mono 8 kHz f32 → 10 ms min/max/RMS bins.
//!
//! ffmpeg's DASH demuxer returned only 3 of 6 s for a saved clip, so we never give it
//! `session.mpd`. Instead, each gap-free run of chunks is piped into ffmpeg's stdin as
//! `init-stream1.m4s` + `chunk-stream1-N.m4s`… (plain fragmented MP4). This also handles pruning
//! after the manifest was written, and needs no long `concat:` command line (Windows limit).

use std::collections::VecDeque;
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

use super::chunks::{AUDIO_INIT, audio_chunk, is_gone, probe_start, probe_video_start};
use super::ffmpeg::{self, FfmpegPaths, ProgressFn};
use crate::error::{AppError, AppResult};
use crate::steam::recordings::ChunkInventory;

pub const SAMPLE_RATE: u32 = 8000;
pub const BIN_MS: u16 = 10;
/// 80 samples = 10 ms.
pub const SAMPLES_PER_BIN: usize = (SAMPLE_RATE as usize) * (BIN_MS as usize) / 1000;
pub const BINS_PER_S: f64 = 1000.0 / BIN_MS as f64;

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

/// Gap-free runs inside `[inv.first, inv.last]`. A missing video or audio chunk ends a run.
pub fn plan_runs(dir: &Path, inv: &ChunkInventory) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    if inv.count == 0 {
        return runs;
    }
    for n in inv.first..=inv.last {
        if inv.missing.binary_search(&n).is_ok() || !dir.join(audio_chunk(n)).is_file() {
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
pub struct Binner {
    pub bins: Vec<Bin>,
    min: f32,
    max: f32,
    sum_sq: f64,
    n: usize,
    /// Samples until the current bin is full.
    left: usize,
}

impl Default for Binner {
    fn default() -> Self {
        Self::starting_at(0)
    }
}

impl Binner {
    /// For samples whose first one is sample `at` from video time 0. The bins lie on the grid of video
    /// time, so they don't depend on where a decode starts; the first can be a partial one.
    pub fn starting_at(at: i64) -> Self {
        let left = SAMPLES_PER_BIN - at.rem_euclid(SAMPLES_PER_BIN as i64) as usize;
        Self { bins: Vec::new(), min: 0.0, max: 0.0, sum_sq: 0.0, n: 0, left }
    }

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
        self.left -= 1;
        if self.left == 0 {
            self.flush();
        }
    }

    fn flush(&mut self) {
        let rms = (self.sum_sq / self.n as f64).sqrt() as f32;
        self.bins.push([self.min, self.max, rms]);
        self.sum_sq = 0.0;
        self.n = 0;
        self.left = SAMPLES_PER_BIN;
    }

    /// Keeps a last partial bin; it still counts as 10 ms.
    pub fn finish(mut self) -> Vec<Bin> {
        if self.n > 0 {
            self.flush();
        }
        self.bins
    }
}

/// Where a run's samples go: bins for the waveform, or the samples themselves.
pub trait Sink: Send + 'static {
    type Item: Copy + Default + Send + 'static;
    /// Samples per item.
    const SAMPLES: usize;
    /// For a run whose first sample is sample `at` from video time 0.
    fn starting_at(at: i64) -> Self;
    fn push(&mut self, s: f32);
    fn finish(self) -> Vec<Self::Item>;
}

impl Sink for Binner {
    type Item = Bin;
    const SAMPLES: usize = SAMPLES_PER_BIN;
    fn starting_at(at: i64) -> Self {
        Binner::starting_at(at)
    }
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
    type Item = f32;
    const SAMPLES: usize = 1;
    fn starting_at(_at: i64) -> Self {
        Self::default()
    }
    fn push(&mut self, s: f32) {
        self.0.push(s);
    }
    fn finish(self) -> Vec<f32> {
        self.0
    }
}

/// Reads ffmpeg's f32le output into a sink.
async fn read_into<S: Sink>(mut stdout: ChildStdout, mut sink: S) -> std::io::Result<Vec<S::Item>> {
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

/// Decodes one run to mono at `rate`, through the ffmpeg audio `filter` if any; `read` consumes
/// ffmpeg's stdout. `written` counts bytes fed to ffmpeg for progress.
///
/// A chunk that was deleted since the run was planned ends the run there; its number comes back too.
#[allow(clippy::too_many_arguments)]
async fn decode_run<R: Send + 'static>(
    paths: &FfmpegPaths,
    dir: &Path,
    run: &Run,
    rate: u32,
    written: Arc<AtomicU64>,
    on_progress: ProgressFn,
    total_bytes: u64,
    cancel: &CancellationToken,
    filter: Option<&str>,
    read: impl FnOnce(ChildStdout) -> JoinHandle<std::io::Result<R>>,
) -> AppResult<(R, Option<u32>)> {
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
    let init = (None, dir.join(AUDIO_INIT));
    let files: Vec<(Option<u32>, PathBuf)> =
        std::iter::once(init).chain((run.first..=run.last).map(|n| (Some(n), dir.join(audio_chunk(n))))).collect();
    let writer = tokio::spawn(async move {
        let mut last_reported = 0.0;
        for (n, f) in files {
            let data = match tokio::fs::read(&f).await {
                Ok(data) => data,
                Err(_) if n.is_some() && is_gone(&f) => return Ok(n),
                Err(e) => return Err(AppError::io(f.display(), e)),
            };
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
        Ok::<_, AppError>(None)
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
    // Without even one chunk ffmpeg has nothing to decode and says so.
    if !matches!(write_result, Ok(Some(n)) if n == run.first) {
        ffmpeg::check_exit(status, stderr, "audio decode").await?;
    }
    Ok((out, write_result?))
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

/// Goes through the runs of an inventory one after the other, each planned again when it is its turn:
/// footage may be deleted meanwhile.
struct Runs<'a> {
    paths: &'a FfmpegPaths,
    dir: &'a Path,
    inv: &'a ChunkInventory,
    segment_s: f64,
    todo: VecDeque<Run>,
    /// Start time of the first video chunk, `None` when it can't be told.
    video_start: Option<f64>,
}

impl<'a> Runs<'a> {
    /// The runs of `inv` from chunk `from` on. `NotFound` without any.
    async fn plan(
        paths: &'a FfmpegPaths,
        dir: &'a Path,
        inv: &'a ChunkInventory,
        segment_s: f64,
        from: u32,
        cancel: &CancellationToken,
    ) -> AppResult<Self> {
        let todo: VecDeque<Run> = plan_runs(dir, inv)
            .into_iter()
            .filter(|r| r.last >= from)
            .map(|r| Run { first: r.first.max(from), ..r })
            .collect();
        if todo.is_empty() {
            return Err(AppError::NotFound(format!("no audio chunks in {}", dir.display())));
        }
        let video_start = match probe_video_start(paths, dir, inv, segment_s, cancel).await {
            Err(AppError::Cancelled) => return Err(AppError::Cancelled),
            Err(e) => {
                log::warn!("probing video start: {}; assuming audio and video start together", e.full());
                None
            }
            Ok(t) => Some(t),
        };
        Ok(Self { paths, dir, inv, segment_s, todo, video_start })
    }

    /// The next run and where it starts in video time.
    ///
    /// Video time 0 is the start of the first video chunk. The audio track starts a bit later
    /// (0.358 s in the sample session); raw f32 output drops that, so each run is placed by its own
    /// probed start time. Falls back to the nominal chunk time when probing fails.
    async fn next(&mut self, cancel: &CancellationToken) -> AppResult<Option<(Run, f64)>> {
        while let Some(run) = self.todo.pop_front() {
            let nominal = f64::from(run.first - self.inv.first) * self.segment_s;
            let chunk = audio_chunk(run.first);
            let start = match self.video_start {
                Some(v0) => probe_start(self.paths, self.dir, AUDIO_INIT, &chunk, cancel).await.map(|a| a - v0),
                None => Ok(nominal),
            };
            match start {
                Ok(at) => return Ok(Some((run, at))),
                Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                Err(_) if is_gone(&self.dir.join(&chunk)) => self.skip(&run, run.first),
                Err(e) => {
                    log::warn!("probing audio start of chunk {}: {}", run.first, e.full());
                    return Ok(Some((run, nominal)));
                }
            }
        }
        Ok(None)
    }

    /// Chunk `gone` of `run` was deleted: goes on with the next one that is there.
    fn skip(&mut self, run: &Run, gone: u32) {
        let next = (gone + 1..=run.last).find(|n| self.dir.join(audio_chunk(*n)).is_file());
        let end = next.map_or(run.last, |n| n - 1);
        log::warn!("chunks {gone}–{end} of {} were deleted before their turn; skipped", self.dir.display());
        if let Some(first) = next {
            self.todo.push_front(Run { first, last: run.last });
        }
    }
}

/// Every chunk was deleted while it was to be read.
fn no_audio_left(dir: &Path) -> AppError {
    AppError::NotFound(format!("no audio left in {}", dir.display()))
}

/// Decodes every run at `rate` and copies the output into a buffer of `total` items that starts
/// at video time 0. Missing chunks, and all before chunk `from`, stay `Item::default()`.
#[allow(clippy::too_many_arguments)]
async fn decode_placed<S: Sink>(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    from: u32,
    rate: u32,
    total: usize,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Vec<S::Item>> {
    let mut runs = Runs::plan(paths, dir, inv, segment_s, from, cancel).await?;
    let total_bytes = input_bytes(dir, runs.todo.make_contiguous())?;
    let written = Arc::new(AtomicU64::new(0));
    let mut out = vec![S::Item::default(); total];
    let mut decoded = false;
    while let Some((run, start_s)) = runs.next(cancel).await? {
        let at = (start_s * f64::from(rate)).round() as i64;
        let (written, on_progress) = (written.clone(), on_progress.clone());
        let read = |out| tokio::spawn(read_into(out, S::starting_at(at)));
        let (items, gone) =
            decode_run(paths, dir, &run, rate, written, on_progress, total_bytes, cancel, None, read).await?;
        let offset = at.div_euclid(S::SAMPLES as i64);
        log::info!("audio run {}–{}: {} items at {offset}", run.first, run.last, items.len());
        decoded |= gone != Some(run.first);
        for (i, b) in items.into_iter().enumerate() {
            let at = offset + i as i64;
            if (0..total as i64).contains(&at) {
                out[at as usize] = b;
            }
        }
        if let Some(gone) = gone {
            runs.skip(&run, gone);
        }
    }
    if !decoded {
        return Err(no_audio_left(dir));
    }
    on_progress(1.0);
    Ok(out)
}

/// Like [`decode_placed`], but sends the samples to `tx` instead of collecting them: a
/// [`Block::Run`] with each run's start index (samples at `rate` from video time 0), then its
/// samples, through the ffmpeg audio `filter` if any. `from` is the first chunk to decode, `inv.first`
/// for all; the times count from `inv.first` anyway. Memory stays small however long the session is.
/// The receiver must keep reading until `tx` is dropped, or cancel `cancel` (ffmpeg then gets killed).
#[allow(clippy::too_many_arguments)]
pub async fn stream_placed(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    from: u32,
    rate: u32,
    filter: Option<&str>,
    tx: &mpsc::Sender<Block>,
    cancel: &CancellationToken,
) -> AppResult<()> {
    let mut runs = Runs::plan(paths, dir, inv, segment_s, from, cancel).await?;
    let mut decoded = false;
    while let Some((run, start_s)) = runs.next(cancel).await? {
        let at = (start_s * f64::from(rate)).round() as i64;
        tx.send(Block::Run(at)).await.map_err(|_| AppError::Cancelled)?;
        let tx = tx.clone();
        let read = |out| tokio::spawn(read_to_channel(out, tx));
        let (written, no_progress) = (Arc::new(AtomicU64::new(0)), Arc::new(|_| {}));
        let ((), gone) = decode_run(paths, dir, &run, rate, written, no_progress, 1, cancel, filter, read).await?;
        decoded |= gone != Some(run.first);
        if let Some(gone) = gone {
            runs.skip(&run, gone);
        }
    }
    if decoded { Ok(()) } else { Err(no_audio_left(dir)) }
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

/// Decodes the audio of the inventory from chunk `from` on into level-0 bins that start at video time 0.
/// Missing chunks, and all before `from`, become silent (zero) bins.
pub async fn extract(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    from: u32,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Vec<Bin>> {
    let total = total_bins(inv, segment_s);
    decode_placed::<Binner>(paths, dir, inv, segment_s, from, SAMPLE_RATE, total, on_progress, cancel).await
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
    let reader = tokio::spawn(read_into(child.stdout.take().expect("stdout is piped"), Binner::default()));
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
    let total = total_samples(inv, segment_s, rate);
    decode_placed::<RawSamples>(paths, dir, inv, segment_s, inv.first, rate, total, Arc::new(|_| {}), cancel).await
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

        // Samples that start 2 before a bin's end: that bin is partial, the next one whole.
        let mut b = Binner::starting_at(-2);
        [0.1, 0.1].into_iter().chain([0.2; SAMPLES_PER_BIN]).for_each(|s| b.push(s));
        assert_eq!(b.finish().iter().map(|b| b[1]).collect::<Vec<_>>(), [0.1, 0.2]);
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
        let bins = extract(&paths, &dir, &inv, 3.0, 1, Arc::new(|_| {}), &CancellationToken::new()).await.unwrap();
        assert_eq!(bins.len(), 600);
        let silent_tail = bins.iter().rev().take_while(|b| b[2] == 0.0).count();
        assert!(silent_tail <= 3, "decoded audio should cover ≈6 s, {silent_tail} empty bins at the end");
        assert!(bins.iter().any(|b| b[2] > 1e-4));
    }
}
