//! Steam's DASH file names and helpers to read them. Used by audio analysis and the preview.

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::ffmpeg::{self, FfmpegPaths};
use crate::error::{AppError, AppResult};
use crate::steam::recordings::ChunkInventory;

pub const AUDIO_INIT: &str = "init-stream1.m4s";
pub const VIDEO_INIT: &str = "init-stream0.m4s";

pub fn audio_chunk(n: u32) -> String {
    stream_chunk(1, n)
}

pub fn video_chunk(n: u32) -> String {
    stream_chunk(0, n)
}

/// The init segment of stream `stream`.
pub fn stream_init(stream: u8) -> String {
    format!("init-stream{stream}.m4s")
}

/// Chunk `n` of stream `stream`.
pub fn stream_chunk(stream: u8, n: u32) -> String {
    format!("chunk-stream{stream}-{n:05}.m4s")
}

/// The files concatenated, in order.
pub async fn read_files(dir: &Path, names: &[String]) -> AppResult<Vec<u8>> {
    let mut out = Vec::new();
    for name in names {
        let p = dir.join(name);
        out.extend(tokio::fs::read(&p).await.map_err(|e| AppError::io(p.display(), e))?);
    }
    Ok(out)
}

/// Whether `file`, which could not be read, isn't there any more: the oldest footage is deleted while a
/// recording is read. Not told by the error alone, which on Windows can be another one.
pub fn is_gone(file: &Path) -> bool {
    !file.exists()
}

/// The start time of the first video chunk of `inv`, which is video time 0. When that chunk was deleted
/// since, it is told by the next one that is there.
pub async fn probe_video_start(
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
    segment_s: f64,
    cancel: &CancellationToken,
) -> AppResult<f64> {
    let mut n = inv.first;
    loop {
        let chunk = video_chunk(n);
        match probe_start(paths, dir, VIDEO_INIT, &chunk, cancel).await {
            Ok(t) => return Ok(t - f64::from(n - inv.first) * segment_s),
            Err(AppError::Cancelled) => return Err(AppError::Cancelled),
            Err(e) => match (n + 1..=inv.last).find(|n| dir.join(video_chunk(*n)).is_file()) {
                Some(next) if is_gone(&dir.join(&chunk)) => n = next,
                _ => return Err(e),
            },
        }
    }
}

/// `start_time` of the single stream in `init + chunk`, in seconds. Steam's chunks carry the
/// time since the recording started, so for chunk `n` this is about `(n − 1) · 3 s`.
pub async fn probe_start(
    paths: &FfmpegPaths,
    dir: &Path,
    init: &str,
    chunk: &str,
    cancel: &CancellationToken,
) -> AppResult<f64> {
    let data = read_files(dir, &[init.to_owned(), chunk.to_owned()]).await?;
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-show_entries", "stream=start_time", "-of", "csv=p=0", "-i", "pipe:0"]);
    let out = ffmpeg::run(cmd, Some(data), None, cancel).await?;
    String::from_utf8_lossy(&out)
        .lines()
        .find_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok())
        .ok_or_else(|| AppError::Ffmpeg(format!("no start time for {chunk}").into()))
}
