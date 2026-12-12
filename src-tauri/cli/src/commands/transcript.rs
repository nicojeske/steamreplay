use std::path::Path;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media;
use steamreplay_core::media::laughter;
use steamreplay_core::steam::recordings::SessionDetail;
use steamreplay_core::transcript::{self, Transcript};
use tokio_util::sync::CancellationToken;

use super::find_detail;
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Transcribed {
    recording: String,
    cached: bool,
    transcript: Transcript,
}

/// A recording's transcript, from the cache or made now (and then cached). With a range, only the
/// segments overlapping it; times are seconds from the recording's start.
pub fn transcript(
    env: &Env,
    recording: &str,
    from: Option<f64>,
    to: Option<f64>,
    threads: Option<usize>,
) -> CliResult<Transcribed> {
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    if detail.chunks.count == 0 {
        return Err(CliError::Invalid(format!("{recording} has no chunks left to transcribe")));
    }
    let duration = media::duration_s(&detail);
    let (from, to) = (from.unwrap_or(0.0), to.unwrap_or(duration));
    if !(from >= 0.0 && from < to && to <= duration) {
        return Err(CliError::Usage(format!(
            "--from {from} and --to {to} must satisfy 0 <= from < to <= {duration} (the recording's length in seconds)"
        )));
    }
    let runtime = runtime()?;
    let threads = threads.unwrap_or_else(laughter::default_threads);
    let (full, cached) = load_or_transcribe(&runtime, env, &detail, settings.ffmpeg_dir.as_deref(), threads)?;
    Ok(Transcribed { recording: detail.summary.id, cached, transcript: full.overlapping(from, to) })
}

pub(super) fn runtime() -> Result<tokio::runtime::Runtime, AppError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| AppError::Io(format!("could not start the async runtime: {e}")))
}

/// The cached transcript, or a new one that is cached after its complete run. Also says whether the cache was used.
pub(super) fn load_or_transcribe(
    runtime: &tokio::runtime::Runtime,
    env: &Env,
    detail: &SessionDetail,
    ffmpeg_dir: Option<&Path>,
    threads: usize,
) -> Result<(Transcript, bool), AppError> {
    let dir = env.cache_root.join(app::TRANSCRIPT_CACHE_DIR);
    let path = transcript::cache_path(&dir, &detail.summary.id, detail.chunks.first, detail.chunks.last);
    if let Some(t) = transcript::load(&path) {
        return Ok((t, true));
    }
    let t = runtime.block_on(transcript::transcribe(detail, ffmpeg_dir, threads, &CancellationToken::new()))?;
    transcript::save(&path, &t)?;
    Ok((t, false))
}
