//! Audio extraction: Steam's AAC chunks → mono 8 kHz f32 → 10 ms min/max/RMS bins.
//!
//! ffmpeg's DASH demuxer returned only 3 of 6 s for a saved clip, so we never give it
//! `session.mpd`. Instead, each gap-free run of chunks is piped into ffmpeg's stdin as
//! `init-stream1.m4s` + `chunk-stream1-N.m4s`… (plain fragmented MP4). This also handles pruning
//! after the manifest was written, and needs no long `concat:` command line (Windows limit).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use serde::Serialize;
use specta::Type;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::ChildStdout;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::chunks::{is_gone, probe_start, probe_video_start, stream_chunk, stream_init};
use super::ffmpeg::{self, FfmpegPaths, ProgressFn};
use super::listen::Listen;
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

/// Whether chunk `n` of every stream of `listen` is there.
fn has_chunk(dir: &Path, listen: Listen, n: u32) -> bool {
    listen.streams().iter().all(|&s| dir.join(stream_chunk(s, n)).is_file())
}

/// Gap-free runs of `listen` inside `[inv.first, inv.last]`. A missing video chunk, or one missing in any
/// stream of the sound, ends a run.
pub fn plan_runs(dir: &Path, inv: &ChunkInventory, listen: Listen) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    if inv.count == 0 {
        return runs;
    }
    for n in inv.first..=inv.last {
        if inv.missing.binary_search(&n).is_ok() || !has_chunk(dir, listen, n) {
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

/// The first chunk of a run that was deleted before its turn, for all streams that are read side by side.
struct Gone(AtomicU32);

impl Gone {
    fn new() -> Arc<Self> {
        Arc::new(Self(AtomicU32::new(u32::MAX)))
    }

    fn report(&self, n: u32) {
        self.0.fetch_min(n, Ordering::Relaxed);
    }

    fn get(&self) -> Option<u32> {
        Some(self.0.load(Ordering::Relaxed)).filter(|n| *n != u32::MAX)
    }
}

/// Decodes one run of stream `stream` to mono at `rate`, through the ffmpeg audio `filter` if any; `read` consumes
/// ffmpeg's stdout. `written` counts bytes fed to ffmpeg for progress.
///
/// A chunk that was deleted since the run was planned ends the run there; `gone` then says which.
#[allow(clippy::too_many_arguments)]
async fn decode_run<R: Send + 'static>(
    paths: &FfmpegPaths,
    dir: &Path,
    stream: u8,
    run: &Run,
    gone: &Arc<Gone>,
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
    let init = (None, dir.join(stream_init(stream)));
    let files: Vec<(Option<u32>, PathBuf)> = std::iter::once(init)
        .chain((run.first..=run.last).map(|n| (Some(n), dir.join(stream_chunk(stream, n)))))
        .collect();
    let deleted = gone.clone();
    let writer = tokio::spawn(async move {
        let mut last_reported = 0.0;
        // How many chunks went to ffmpeg.
        let mut fed = 0u32;
        for (n, f) in files {
            if n.zip(deleted.get()).is_some_and(|(n, gone)| n >= gone) {
                break; // Deleted in the other stream.
            }
            let data = match tokio::fs::read(&f).await {
                Ok(data) => data,
                Err(_) if n.is_some() && is_gone(&f) => {
                    deleted.report(n.unwrap_or_default());
                    break;
                }
                Err(e) => return Err(AppError::io(f.display(), e)),
            };
            if stdin.write_all(&data).await.is_err() {
                break; // ffmpeg exited; its stderr tells why
            }
            fed += u32::from(n.is_some());
            let done = written.fetch_add(data.len() as u64, Ordering::Relaxed) + data.len() as u64;
            let fraction = done as f64 / total_bytes.max(1) as f64;
            if fraction - last_reported >= 0.005 {
                last_reported = fraction;
                on_progress(fraction.min(1.0));
            }
        }
        Ok::<_, AppError>(fed)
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
    if !(matches!(write_result, Ok(0)) && gone.get() == Some(run.first)) {
        ffmpeg::check_exit(status, stderr, "audio decode").await?;
    }
    write_result?;
    Ok(out)
}

/// Bytes `decode_run` will feed of `stream` for all runs, for progress.
fn input_bytes(dir: &Path, stream: u8, runs: &[Run]) -> AppResult<u64> {
    let init = dir.join(stream_init(stream));
    let init_len = std::fs::metadata(&init).map_err(|e| AppError::io(init.display(), e))?.len();
    Ok(runs
        .iter()
        .flat_map(|r| r.first..=r.last)
        .map(|n| std::fs::metadata(dir.join(stream_chunk(stream, n))).map_or(0, |m| m.len()))
        .sum::<u64>()
        + init_len * runs.len() as u64)
}

/// Goes through the runs of an inventory one after the other, each planned again when it is its turn:
/// footage may be deleted meanwhile.
struct Runs<'a> {
    paths: &'a FfmpegPaths,
    dir: &'a Path,
    inv: &'a ChunkInventory,
    listen: Listen,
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
        listen: Listen,
        segment_s: f64,
        from: u32,
        cancel: &CancellationToken,
    ) -> AppResult<Self> {
        let todo: VecDeque<Run> = plan_runs(dir, inv, listen)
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
        Ok(Self { paths, dir, inv, listen, segment_s, todo, video_start })
    }

    /// The next run and where each stream of the sound starts in video time.
    ///
    /// Video time 0 is the start of the first video chunk. The audio track starts a bit later
    /// (0.358 s in the sample session); raw f32 output drops that, so each run is placed by its own
    /// probed start time. Falls back to the nominal chunk time when probing fails.
    async fn next(&mut self, cancel: &CancellationToken) -> AppResult<Option<(Run, Vec<f64>)>> {
        while let Some(run) = self.todo.pop_front() {
            let mut starts = Vec::new();
            for &stream in self.listen.streams() {
                match self.start(stream, &run, cancel).await? {
                    Some(at) => starts.push(at),
                    None => break,
                }
            }
            if starts.len() == self.listen.streams().len() {
                return Ok(Some((run, starts)));
            }
            self.skip(&run, run.first);
        }
        Ok(None)
    }

    /// Where `stream` starts in `run`; `None` when its first chunk was deleted.
    async fn start(&self, stream: u8, run: &Run, cancel: &CancellationToken) -> AppResult<Option<f64>> {
        let nominal = f64::from(run.first - self.inv.first) * self.segment_s;
        let Some(v0) = self.video_start else { return Ok(Some(nominal)) };
        let chunk = stream_chunk(stream, run.first);
        match probe_start(self.paths, self.dir, &stream_init(stream), &chunk, cancel).await {
            Ok(at) => Ok(Some(at - v0)),
            Err(AppError::Cancelled) => Err(AppError::Cancelled),
            Err(_) if is_gone(&self.dir.join(&chunk)) => Ok(None),
            Err(e) => {
                log::warn!("probing audio start of chunk {}: {}", run.first, e.full());
                Ok(Some(nominal))
            }
        }
    }

    /// Chunk `gone` of `run` was deleted: goes on with the next one that is there.
    fn skip(&mut self, run: &Run, gone: u32) {
        let next = (gone + 1..=run.last).find(|n| has_chunk(self.dir, self.listen, *n));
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

/// Decodes every run of `listen`, a sound of one stream, at `rate` and copies the output into a buffer of
/// `total` items that starts at video time 0. Missing chunks, and all before chunk `from`, stay `Item::default()`.
#[allow(clippy::too_many_arguments)]
async fn decode_placed<S: Sink>(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    listen: Listen,
    from: u32,
    rate: u32,
    total: usize,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Vec<S::Item>> {
    let &[stream] = listen.streams() else { unreachable!("{listen:?} is no sound of one stream") };
    let mut runs = Runs::plan(paths, dir, inv, listen, segment_s, from, cancel).await?;
    let total_bytes = input_bytes(dir, stream, runs.todo.make_contiguous())?;
    let written = Arc::new(AtomicU64::new(0));
    let mut out = vec![S::Item::default(); total];
    let mut decoded = false;
    while let Some((run, starts)) = runs.next(cancel).await? {
        let at = (starts[0] * f64::from(rate)).round() as i64;
        let gone = Gone::new();
        let (written, on_progress) = (written.clone(), on_progress.clone());
        let read = |out| tokio::spawn(read_into(out, S::starting_at(at)));
        let items =
            decode_run(paths, dir, stream, &run, &gone, rate, written, on_progress, total_bytes, cancel, None, read)
                .await?;
        let gone = gone.get();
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

/// Like [`decode_placed`], but for any `listen`, and sends the samples to `tx` instead of collecting them: a
/// [`Block::Run`] with each run's start index (samples at `rate` from video time 0), then its
/// samples, through the ffmpeg audio `filter` if any. `from` is the first chunk to decode, `inv.first`
/// for all; the times count from `inv.first` anyway. Memory stays small however long the session is.
/// The receiver must keep reading until `tx` is dropped, or cancel `cancel` (ffmpeg then gets killed).
/// A sound of several streams is their samples added up; the `filter` runs before that, so it has to be linear.
#[allow(clippy::too_many_arguments)]
pub async fn stream_placed(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    listen: Listen,
    from: u32,
    rate: u32,
    filter: Option<&str>,
    tx: &mpsc::Sender<Block>,
    cancel: &CancellationToken,
) -> AppResult<()> {
    stream_runs(Runs::plan(paths, dir, inv, listen, segment_s, from, cancel).await?, rate, filter, tx, cancel).await
}

/// Decodes what [`Runs`] has planned; see [`stream_placed`].
async fn stream_runs(
    mut runs: Runs<'_>,
    rate: u32,
    filter: Option<&str>,
    tx: &mpsc::Sender<Block>,
    cancel: &CancellationToken,
) -> AppResult<()> {
    let (paths, dir, listen) = (runs.paths, runs.dir, runs.listen);
    let mut decoded = false;
    let decode = async |stream, run: &Run, gone: &Arc<Gone>, tx: mpsc::Sender<Block>, cancel: &CancellationToken| {
        let read = |out| tokio::spawn(read_to_channel(out, tx));
        let (written, no_progress) = (Arc::new(AtomicU64::new(0)), Arc::new(|_| {}));
        decode_run(paths, dir, stream, run, gone, rate, written, no_progress, 1, cancel, filter, read).await
    };
    while let Some((run, starts)) = runs.next(cancel).await? {
        let at = |stream: usize| (starts[stream] * f64::from(rate)).round() as i64;
        let gone = Gone::new();
        match *listen.streams() {
            [stream] => {
                tx.send(Block::Run(at(0))).await.map_err(|_| AppError::Cancelled)?;
                decode(stream, &run, &gone, tx.clone(), cancel).await?;
            }
            [a, b] => {
                let ((tx_a, rx_a), (tx_b, rx_b)) = (mpsc::channel(16), mpsc::channel(16));
                // One that fails stops the other.
                let both = cancel.child_token();
                let one =
                    async |stream, tx| decode(stream, &run, &gone, tx, &both).await.inspect_err(|_| both.cancel());
                let tail = (TAIL_S * f64::from(rate)) as usize;
                let sum = async {
                    let r = add_up((at(0), rx_a), (at(1), rx_b), tail, tx).await;
                    r.inspect_err(|_| both.cancel())
                };
                let (a, b, sum) = tokio::join!(one(a, tx_a), one(b, tx_b), sum);
                sum?;
                match (a, b) {
                    (Err(AppError::Cancelled), Err(e)) | (Err(e), _) | (_, Err(e)) => return Err(e),
                    _ => {}
                }
            }
            _ => unreachable!("a sound has one or two streams"),
        }
        let gone = gone.get();
        decoded |= gone != Some(run.first);
        if let Some(gone) = gone {
            runs.skip(&run, gone);
        }
    }
    if decoded { Ok(()) } else { Err(no_audio_left(dir)) }
}

/// How long one of two streams may go on after the other has ended: the last sound of a chunk doesn't end at
/// the same sample in both. More than that is footage deleted in the other, and less than a chunk, so that
/// nothing reaches into the next run.
const TAIL_S: f64 = 0.5;

/// Sends the sum of two streams of samples as one run, each starting at its own index. After one of them has
/// ended, `tail` more samples of the other are used; the rest is read and dropped.
async fn add_up(
    a: (i64, mpsc::Receiver<Block>),
    b: (i64, mpsc::Receiver<Block>),
    tail: usize,
    tx: &mpsc::Sender<Block>,
) -> AppResult<()> {
    let start = a.0.min(b.0);
    let (lead_a, lead_b) = ((a.0 - start) as usize, (b.0 - start) as usize);
    let (mut rx_a, mut rx_b) = (a.1, b.1);
    tx.send(Block::Run(start)).await.map_err(|_| AppError::Cancelled)?;
    let (mut a, mut b) = (vec![0f32; lead_a], vec![0f32; lead_b]);
    let (mut more_a, mut more_b) = (true, true);
    let mut tail = tail;
    while more_a || more_b || !a.is_empty() || !b.is_empty() {
        if more_a && a.is_empty() {
            more_a = receive(&mut rx_a, &mut a).await;
        } else if more_b && b.is_empty() {
            more_b = receive(&mut rx_b, &mut b).await;
        } else if a.is_empty() || b.is_empty() {
            // The empty one has ended.
            let mut rest = std::mem::take(if a.is_empty() { &mut b } else { &mut a });
            rest.truncate(tail);
            tail -= rest.len();
            if !rest.is_empty() {
                tx.send(Block::Samples(rest)).await.map_err(|_| AppError::Cancelled)?;
            }
        } else {
            let n = a.len().min(b.len());
            let sum = a.drain(..n).zip(b.drain(..n)).map(|(x, y)| x + y).collect();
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

/// Decodes `listen`, a sound of one stream, from chunk `from` of the inventory on into level-0 bins that start at video time 0.
/// Missing chunks, and all before `from`, become silent (zero) bins.
#[allow(clippy::too_many_arguments)]
pub async fn extract(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    listen: Listen,
    from: u32,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Vec<Bin>> {
    let total = total_bins(inv, segment_s);
    decode_placed::<Binner>(paths, dir, inv, segment_s, listen, from, SAMPLE_RATE, total, on_progress, cancel).await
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
    decode_placed::<RawSamples>(
        paths,
        dir,
        inv,
        segment_s,
        Listen::Mix,
        inv.first,
        rate,
        total,
        Arc::new(|_| {}),
        cancel,
    )
    .await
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

    /// The loudest sample of each second of what `rx` gets, in video time.
    async fn peaks(mut rx: mpsc::Receiver<Block>, seconds: usize) -> Vec<f32> {
        let (mut peaks, mut pos, mut end) = (vec![0f32; seconds], 0i64, i64::MIN);
        while let Some(block) = rx.recv().await {
            match block {
                Block::Run(at) => {
                    assert!(at >= end, "a run starts at {at}, inside the one before, which went to {end}");
                    pos = at;
                }
                Block::Samples(v) => {
                    for s in v {
                        if let Some(p) = peaks.get_mut(pos.div_euclid(i64::from(SAMPLE_RATE)) as usize) {
                            *p = p.max(s.abs());
                        }
                        pos += 1;
                    }
                    end = pos;
                }
            }
        }
        peaks
    }

    #[tokio::test]
    async fn footage_deleted_during_the_decode_of_two_streams_is_a_gap_in_both() {
        use steamreplay_testkit::nightcap::{self, Sound, Sounds, Spec};
        let Ok(paths) = ffmpeg::locate(None) else { return eprintln!("ffmpeg not found, skipping") };
        // The Mic is half as loud as Voice, so that the peak tells who is heard.
        let tone = |hz: u32, volume: f64| Sound::Lavfi(format!("aevalsrc='{volume}*sin(2*PI*{hz}*t)':s=48000"));
        let sounds = || Sounds { mic: tone(500, 0.2), voice: tone(300, 0.4), ..Default::default() };
        // Deleted: of both, or for a moment only of one of them.
        for (streams, gone) in [(vec![3, 4], 4..=5u32), (vec![3], 4..=4), (vec![4], 4..=4), (vec![3, 4], 1..=1)] {
            let root = tempfile::tempdir().unwrap();
            let r =
                nightcap::make(&paths.ffmpeg, root.path(), Spec { chunks: 8, sounds: sounds(), ..Default::default() });
            let inv = ChunkInventory { first: 1, last: 8, count: 8, missing: vec![] };
            let cancel = CancellationToken::new();
            let runs = Runs::plan(&paths, &r.dir, &inv, Listen::MicAndVoice, 3.0, 1, &cancel).await.unwrap();
            assert_eq!(runs.todo, [Run { first: 1, last: 8 }]);
            for n in gone.clone() {
                streams.iter().for_each(|&s| std::fs::remove_file(r.chunk(s, n)).unwrap());
            }
            let (tx, rx) = mpsc::channel(16);
            let decode = async {
                stream_runs(runs, SAMPLE_RATE, None, &tx, &cancel).await.unwrap();
                drop(tx);
            };
            let ((), peaks) = tokio::join!(decode, peaks(rx, 24));
            for n in 1..=8u32 {
                // The middle second of the chunk.
                let peak = peaks[(n as usize - 1) * 3 + 1];
                if gone.contains(&n) {
                    assert!(peak < 0.01, "{streams:?}: chunk {n} is silent: {peak}");
                } else {
                    assert!((0.55..0.65).contains(&peak), "{streams:?}: chunk {n} has both: {peak}");
                }
            }
        }
    }

    #[test]
    fn runs_and_gaps() {
        let dir = tempfile::tempdir().unwrap();
        for n in [10, 11, 12, 14, 16, 17] {
            fs::write(dir.path().join(stream_chunk(1, n)), b"a").unwrap();
        }
        // 13: both missing; 15: video exists, audio missing; 18: audio missing at the end.
        let inv = ChunkInventory { first: 10, last: 18, count: 8, missing: vec![13] };
        let runs = plan_runs(dir.path(), &inv, Listen::Mix);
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
        assert!(plan_runs(dir.path(), &ChunkInventory::default(), Listen::Mix).is_empty());
    }

    /// Needs ffmpeg/ffprobe on PATH. Audio-only copy of the 2-chunk sample clip.
    #[tokio::test]
    #[ignore]
    async fn extract_clip_fixture() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/clip_1478500_audio");
        let paths = ffmpeg::locate(None).unwrap();
        let inv = ChunkInventory { first: 1, last: 2, count: 2, missing: vec![] };
        // The fixture has no video chunks, so the video probe fails and runs use nominal times.
        let bins = extract(&paths, &dir, &inv, 3.0, Listen::Mix, 1, Arc::new(|_| {}), &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(bins.len(), 600);
        let silent_tail = bins.iter().rev().take_while(|b| b[2] == 0.0).count();
        assert!(silent_tail <= 3, "decoded audio should cover ≈6 s, {silent_tail} empty bins at the end");
        assert!(bins.iter().any(|b| b[2] > 1e-4));
    }
}
