use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::media;
use steamreplay_core::media::frames::{self, Tile};
use tokio_util::sync::CancellationToken;

use super::{ensure_chunks, ensure_not_trimmed, find_detail, runtime, since_pages};
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Framed {
    recording: String,
    path: String,
    cached: bool,
    width: u32,
    height: u32,
    tiles: Vec<Tile>,
}

/// A contact sheet of frames around second `at` of a recording, from the cache or made now.
/// Needs ffmpeg but no model, and ffmpeg only when the sheet is not cached. `at` and the tiles' times
/// are those of the pages with `offset` (see [`since_pages`]).
pub fn frames(
    env: &Env,
    recording: &str,
    at: f64,
    span: Option<f64>,
    tiles: Option<u32>,
    offset: Option<f64>,
) -> CliResult<Framed> {
    let span = span.unwrap_or(frames::DEFAULT_SPAN_S);
    let tiles = tiles.unwrap_or(frames::DEFAULT_TILES);
    if !(frames::MIN_SPAN_S..=frames::MAX_SPAN_S).contains(&span) {
        return Err(CliError::Usage(format!(
            "--span {span} must be between {} and {} seconds",
            frames::MIN_SPAN_S,
            frames::MAX_SPAN_S
        )));
    }
    if !(1..=frames::MAX_TILES).contains(&tiles) {
        return Err(CliError::Usage(format!("--tiles {tiles} must be between 1 and {}", frames::MAX_TILES)));
    }
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "show")?;
    let duration = media::duration_s(&detail);
    let by_s = since_pages(&detail.summary, offset);
    let at = at + by_s;
    ensure_not_trimmed(at, by_s, "--at")?;
    if !(0.0..=duration).contains(&at) {
        return Err(CliError::Usage(format!(
            "--at {at} must be inside the recording: 0 to {duration} seconds from its start"
        )));
    }
    let dir = env.cache_root.join(app::FRAMES_CACHE_DIR);
    let sheet = runtime()?.block_on(frames::contact_sheet(
        settings.ffmpeg_dir.as_deref(),
        &dir,
        &detail,
        at,
        span,
        tiles,
        &CancellationToken::new(),
    ))?;
    Ok(Framed {
        recording: detail.summary.id,
        path: sheet.path.to_string_lossy().into_owned(),
        cached: sheet.cached,
        width: sheet.width,
        height: sheet.height,
        tiles: sheet.tiles.into_iter().map(|t| Tile { at_s: t.at_s - by_s, ..t }).collect(),
    })
}
