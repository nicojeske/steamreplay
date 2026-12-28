//! A frame from any time of a recording, and **contact sheets** made of such frames.
//!
//! The app's hover frames (`thumbs`) only show the first frame of a chunk. Here a time in
//! seconds picks the chunk that holds it (`first + ⌊t / segment⌋`) and the frame is decoded at
//! the offset inside that chunk: `init segment + chunk` through ffmpeg, an accurate seek (decode
//! and drop), one frame, scaled to [`TILE_WIDTH`] px wide.
//!
//! A sheet shows [`Tile`]s evenly spaced around a time, [`COLUMNS`] per row, row-major, without
//! text on it (no `drawtext`, so no font setup on Windows). A tile inside missing footage is
//! black, also footage that was deleted while the sheet was made. Sheets are cached as JPEG files in one folder, named by everything that decides their
//! content, and written through a temp file and a rename.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use super::chunks::{self, VIDEO_INIT};
use super::ffmpeg::{self, FfmpegPaths};
use super::pyramid::cache_stem;
use super::{round_s, segment_s};
use crate::error::{AppError, AppResult};
use crate::steam::recordings::SessionDetail;

/// Width of one tile in pixels; the height follows the footage's aspect ratio.
pub const TILE_WIDTH: u32 = 480;
/// Tiles per row of a sheet.
pub const COLUMNS: u32 = 3;
pub const DEFAULT_SPAN_S: f64 = 30.0;
pub const DEFAULT_TILES: u32 = 6;
pub const MIN_SPAN_S: f64 = 1.0;
pub const MAX_SPAN_S: f64 = 600.0;
pub const MAX_TILES: u32 = 12;
/// JPEG quality of a sheet (ffmpeg's `-q:v`, 2 best to 31 worst).
const JPEG_QUALITY: &str = "3";
/// Tile height when nothing says better: 16:9.
const FALLBACK_TILE_HEIGHT: u32 = 270;
/// Frames decoded at once.
const DECODERS: usize = 4;
/// How far past a chunk's last frame the last frame is held, so a time between that frame and
/// the chunk's end still gets one. Longer than any segment.
const HOLD_S: f64 = 3.0;

/// One frame of a sheet: the time it shows, in seconds from the recording's start, and whether
/// that time falls in missing footage (the tile is then black).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tile {
    pub at_s: f64,
    pub missing: bool,
}

/// A contact sheet on disk.
#[derive(Debug, Clone, PartialEq)]
pub struct Sheet {
    pub path: PathBuf,
    /// Whether the file existed before this call.
    pub cached: bool,
    pub width: u32,
    pub height: u32,
    /// In reading order.
    pub tiles: Vec<Tile>,
}

/// The tiles of a sheet around `at_s`: centres evenly spaced across `[at − span/2, at + span/2]`
/// clamped to the recording, so a 6-tile 30-s sheet in the middle shows 2.5 s, 7.5 s, … from the
/// window's start. Times are rounded to 0.01 s.
pub fn plan(detail: &SessionDetail, at_s: f64, span_s: f64, tiles: u32) -> Vec<Tile> {
    let duration = super::duration_s(detail);
    let start = (at_s - span_s / 2.0).max(0.0);
    let end = (at_s + span_s / 2.0).min(duration);
    let step = (end - start) / f64::from(tiles);
    (0..tiles)
        .map(|i| {
            let at_s = round_s(start + (f64::from(i) + 0.5) * step);
            Tile { at_s, missing: detail.chunks.missing.contains(&chunk_at(detail, at_s).0) }
        })
        .collect()
}

/// The chunk that holds second `t_s` of the recording, and the offset of `t_s` inside it.
fn chunk_at(detail: &SessionDetail, t_s: f64) -> (u32, f64) {
    let seg = segment_s(detail);
    let index = (t_s / seg).floor().max(0.0);
    let n = detail.chunks.first.saturating_add(index as u32).min(detail.chunks.last);
    (n, (t_s - index * seg).max(0.0))
}

/// Where the sheet for these arguments lives in `dir`. The recording, its chunk range, `at`,
/// span and tile count (times to the millisecond) are all in the name.
pub fn cache_path(dir: &Path, detail: &SessionDetail, at_s: f64, span_s: f64, tiles: u32) -> PathBuf {
    let ms = |s: f64| (s * 1000.0).round() as u64;
    dir.join(format!(
        "{}-{}-{}-{}-{}-{tiles}.jpg",
        cache_stem(&detail.summary.id),
        detail.chunks.first,
        detail.chunks.last,
        ms(at_s),
        ms(span_s),
    ))
}

/// The sheet around `at_s`, from the cache in `dir` or made now. ffmpeg is only looked for when
/// the sheet has to be made. The arguments must already be inside their limits: `at_s` within the
/// recording, `span_s` within [`MIN_SPAN_S`]..=[`MAX_SPAN_S`], `tiles` within 1..=[`MAX_TILES`].
pub async fn contact_sheet(
    ffmpeg_dir: Option<&Path>,
    dir: &Path,
    detail: &SessionDetail,
    at_s: f64,
    span_s: f64,
    tiles: u32,
    cancel: &CancellationToken,
) -> AppResult<Sheet> {
    let path = cache_path(dir, detail, at_s, span_s, tiles);
    let plan = plan(detail, at_s, span_s, tiles);
    if let Some((width, height)) = std::fs::read(&path).ok().as_deref().and_then(jpeg_size) {
        return Ok(Sheet { path, cached: true, width, height, tiles: plan });
    }
    let mut plan = plan;
    let paths = Arc::new(ffmpeg::locate(ffmpeg_dir)?);
    let (jpeg, width, height) = render(&paths, detail, &mut plan, cancel).await?;
    write_atomic(&path, &jpeg)?;
    Ok(Sheet { path, cached: false, width, height, tiles: plan })
}

/// The sheet's JPEG and its size.
async fn render(
    paths: &Arc<FfmpegPaths>,
    detail: &SessionDetail,
    plan: &mut [Tile],
    cancel: &CancellationToken,
) -> AppResult<(Vec<u8>, u32, u32)> {
    let frames = decode_all(paths, detail, plan, cancel).await?;
    let (width, height) =
        frames.iter().flatten().find_map(|png| png_size(png)).unwrap_or((TILE_WIDTH, fallback_height(detail)));
    let black =
        if frames.iter().any(Option::is_none) { Some(black_tile(paths, width, height, cancel).await?) } else { None };
    let mut pngs = Vec::new();
    for frame in &frames {
        pngs.extend_from_slice(frame.as_ref().or(black.as_ref()).expect("a black tile was made for the gaps"));
    }
    let rows = (plan.len() as u32).div_ceil(COLUMNS);
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    cmd.args(["-f", "image2pipe", "-c:v", "png", "-i", "pipe:0"])
        .args(["-vf", &format!("scale={width}:{height},tile={COLUMNS}x{rows}")])
        .args(["-frames:v", "1", "-q:v", JPEG_QUALITY, "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"]);
    let jpeg = ffmpeg::run(cmd, Some(pngs), None, cancel).await?;
    if jpeg.is_empty() {
        return Err(AppError::Ffmpeg("ffmpeg made no contact sheet".into()));
    }
    Ok((jpeg, width * COLUMNS, height * rows))
}

/// The tiles' frames as PNG, `None` for a tile in missing footage, which is marked in `plan`. A few are
/// decoded at once.
async fn decode_all(
    paths: &Arc<FfmpegPaths>,
    detail: &SessionDetail,
    plan: &mut [Tile],
    cancel: &CancellationToken,
) -> AppResult<Vec<Option<Vec<u8>>>> {
    let permits = Arc::new(Semaphore::new(DECODERS));
    let mut jobs = JoinSet::new();
    for (i, tile) in plan.iter().enumerate().filter(|(_, t)| !t.missing) {
        let (n, offset) = chunk_at(detail, tile.at_s);
        let (paths, permits, cancel) = (paths.clone(), permits.clone(), cancel.clone());
        let dir = detail.summary.dir.clone();
        jobs.spawn(async move {
            let _permit = permits.acquire().await.map_err(|e| AppError::Io(e.to_string().into()))?;
            match frame_at(&paths, &dir, n, offset, &cancel).await {
                Ok(png) => Ok((i, Some(png))),
                Err(AppError::Cancelled) => Err(AppError::Cancelled),
                // Deleted since the recording was read. Not so without the init segment: then it is all gone.
                Err(e) if chunks::is_gone(&dir.join(chunks::video_chunk(n))) && dir.join(VIDEO_INIT).is_file() => {
                    log::warn!("frames: chunk {n} is no longer there, its tile is black ({e})");
                    Ok((i, None))
                }
                Err(e) => Err(e),
            }
        });
    }
    let mut frames = vec![None; plan.len()];
    while let Some(done) = jobs.join_next().await {
        let (i, png) = done.map_err(|e| AppError::Io(format!("background task failed: {e}").into()))??;
        plan[i].missing |= png.is_none();
        frames[i] = png;
    }
    Ok(frames)
}

/// The frame at `offset_s` inside chunk `n` of the recording in `session_dir`, as a PNG
/// [`TILE_WIDTH`] px wide. The first frame at or after the offset; past the chunk's last frame,
/// that last frame.
pub async fn frame_at(
    paths: &FfmpegPaths,
    session_dir: &Path,
    n: u32,
    offset_s: f64,
    cancel: &CancellationToken,
) -> AppResult<Vec<u8>> {
    let data = chunks::read_files(session_dir, &[VIDEO_INIT.to_owned(), chunks::video_chunk(n)]).await?;
    let filter = format!(
        "tpad=stop_mode=clone:stop_duration={HOLD_S},trim=start={offset_s:.3},setpts=PTS-STARTPTS,scale={TILE_WIDTH}:-2"
    );
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    cmd.args([
        "-f",
        "mp4",
        "-i",
        "pipe:0",
        "-vf",
        &filter,
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-c:v",
        "png",
        "pipe:1",
    ]);
    let png = ffmpeg::run(cmd, Some(data), None, cancel).await?;
    if png.is_empty() {
        return Err(AppError::Ffmpeg(
            format!("no frame at {offset_s:.2} s in chunk {n} of {}", session_dir.display()).into(),
        ));
    }
    Ok(png)
}

/// A black PNG tile.
async fn black_tile(paths: &FfmpegPaths, width: u32, height: u32, cancel: &CancellationToken) -> AppResult<Vec<u8>> {
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    cmd.args(["-f", "lavfi", "-i", &format!("color=c=black:s={width}x{height}")]).args([
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-c:v",
        "png",
        "pipe:1",
    ]);
    ffmpeg::run(cmd, None, None, cancel).await
}

/// Tile height for footage that gave no frame to measure: from the MPD's video size, else 16:9.
fn fallback_height(detail: &SessionDetail) -> u32 {
    let video = detail.mpd.as_ref().map(|m| &m.video);
    match video.and_then(|v| v.width.zip(v.height)) {
        Some((w, h)) if w > 0 && h > 0 => {
            (f64::from(TILE_WIDTH) * f64::from(h) / f64::from(w) / 2.0).round() as u32 * 2
        }
        _ => FALLBACK_TILE_HEIGHT,
    }
}

fn write_atomic(path: &Path, data: &[u8]) -> AppResult<()> {
    let dir = path.parent().ok_or_else(|| AppError::Io(format!("bad cache path {}", path.display()).into()))?;
    std::fs::create_dir_all(dir).map_err(|e| AppError::io(dir.display(), e))?;
    let tmp = path.with_extension("tmp");
    let result = std::fs::write(&tmp, data).and_then(|()| std::fs::rename(&tmp, path));
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::io(path.display(), e));
    }
    Ok(())
}

/// Width and height from a PNG's IHDR chunk.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    let be = |at: usize| png.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    (png.get(..8)? == b"\x89PNG\r\n\x1a\n").then_some(())?;
    Some((be(16)?, be(20)?))
}

/// Width and height from a JPEG's start-of-frame segment.
fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2;
    (jpeg.get(..2)? == [0xFF, 0xD8]).then_some(())?;
    while i + 4 <= jpeg.len() {
        if jpeg[i] != 0xFF {
            return None;
        }
        let marker = jpeg[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        let len = usize::from(u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]));
        // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
        if (0xC0..=0xCF).contains(&marker) && ![0xC4, 0xC8, 0xCC].contains(&marker) {
            let sof = jpeg.get(i + 5..i + 9)?;
            return Some((
                u32::from(u16::from_be_bytes([sof[2], sof[3]])),
                u32::from(u16::from_be_bytes([sof[0], sof[1]])),
            ));
        }
        i += 2 + len;
    }
    None
}
