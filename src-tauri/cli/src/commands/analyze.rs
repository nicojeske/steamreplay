use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths, ProgressFn};
use steamreplay_core::media::laughter::{self, model::Model};
use steamreplay_core::media::{self};
use steamreplay_core::steam::recordings::SessionDetail;
use tokio_util::sync::CancellationToken;

use super::find_detail;
use super::transcript::load_or_transcribe;
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analyzed {
    recording: String,
    duration_s: f64,
    steps: Steps,
}

#[derive(Serialize)]
struct Steps {
    waveform: Step,
    laughter: Step,
    transcript: TranscriptStep,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptStep {
    cached: bool,
    seconds: f64,
    words: usize,
    speech_s: f64,
}

#[derive(Serialize)]
struct Step {
    cached: bool,
    seconds: f64,
}

/// The warm-up: waveform, then laughter, each skipped when its cache is valid. Caches are the
/// app's own files, so the app opens a warmed-up recording instantly. A failing step ends the
/// call with its name in front of the message; earlier steps keep their caches.
pub fn analyze(env: &Env, recording: &str, threads: Option<usize>) -> CliResult<Analyzed> {
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    if detail.chunks.count == 0 {
        return Err(CliError::Invalid(format!("{recording} has no chunks left to analyze")));
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| AppError::Io(format!("could not start the async runtime: {e}")))?;
    let ffmpeg_dir = settings.ffmpeg_dir.as_deref();
    let waveform = step("waveform", || waveform(&runtime, env, &detail, ffmpeg_dir))?;
    let threads = threads.unwrap_or_else(laughter::default_threads);
    let laughter = step("laughter", || laughter(&runtime, env, &detail, ffmpeg_dir, threads))?;
    let mut made = None;
    let timed = step("transcript", || {
        let (t, cached) = load_or_transcribe(&runtime, env, &detail, ffmpeg_dir, threads)?;
        made = Some(t);
        Ok(cached)
    })?;
    let t = made.expect("a finished transcript step has its transcript");
    let transcript =
        TranscriptStep { cached: timed.cached, seconds: timed.seconds, words: t.word_count(), speech_s: t.speech_s };
    Ok(Analyzed {
        recording: detail.summary.id.clone(),
        duration_s: media::duration_s(&detail),
        steps: Steps { waveform, laughter, transcript },
    })
}

/// Runs one step, timing it and naming it in its error. `run` returns whether the cache was used.
fn step(name: &str, run: impl FnOnce() -> Result<bool, AppError>) -> Result<Step, AppError> {
    log::info!("{name}: start");
    let t = Instant::now();
    let cached = run().map_err(|e| prefix(name, e))?;
    let seconds = t.elapsed().as_secs_f64();
    log::info!("{name}: {} in {seconds:.1} s", if cached { "cached" } else { "done" });
    Ok(Step { cached, seconds })
}

/// The error with `name: ` in front of its message, keeping its kind.
fn prefix(name: &str, e: AppError) -> AppError {
    let m = |s: String| format!("{name}: {s}");
    match e {
        AppError::NotFound(s) => AppError::NotFound(m(s)),
        AppError::Io(s) => AppError::Io(m(s)),
        AppError::Parse(s) => AppError::Parse(m(s)),
        AppError::Store(s) => AppError::Store(m(s)),
        AppError::Ffmpeg(s) => AppError::Ffmpeg(m(s)),
        AppError::Fireshare(s) => AppError::Fireshare(m(s)),
        AppError::Model(s) => AppError::Model(m(s)),
        AppError::Cancelled => AppError::Cancelled,
    }
}

fn locate_ffmpeg(ffmpeg_dir: Option<&Path>) -> Result<FfmpegPaths, AppError> {
    ffmpeg::locate(ffmpeg_dir)
}

fn progress(name: &'static str) -> ProgressFn {
    Arc::new(move |fraction| log::debug!("{name}: {:.0} %", fraction * 100.0))
}

fn waveform(
    runtime: &tokio::runtime::Runtime,
    env: &Env,
    detail: &SessionDetail,
    ffmpeg_dir: Option<&Path>,
) -> Result<bool, AppError> {
    let dir = env.cache_root.join(app::WAVEFORM_CACHE_DIR);
    if media::load_cached(&dir, detail).is_some() {
        return Ok(true);
    }
    let paths = locate_ffmpeg(ffmpeg_dir)?;
    runtime.block_on(media::analyze(&paths, &dir, detail, progress("waveform"), &CancellationToken::new()))?;
    Ok(false)
}

fn laughter(
    runtime: &tokio::runtime::Runtime,
    env: &Env,
    detail: &SessionDetail,
    ffmpeg_dir: Option<&Path>,
    threads: usize,
) -> Result<bool, AppError> {
    let (first, last) = (detail.chunks.first, detail.chunks.last);
    let path = laughter::cache_path(&env.cache_root.join(app::LAUGHTER_CACHE_DIR), &detail.summary.id, first, last);
    if laughter::load(&path).is_some() {
        return Ok(true);
    }
    let model = Arc::new(Model::load(&app::find_model(laughter::MODEL_FILE, None)?)?);
    let paths = locate_ffmpeg(ffmpeg_dir)?;
    let curve = runtime.block_on(laughter::analyze(
        &paths,
        &detail.summary.dir,
        &detail.chunks,
        media::segment_s(detail),
        model,
        threads,
        progress("laughter"),
        &CancellationToken::new(),
    ))?;
    laughter::save(&path, &curve)?;
    Ok(false)
}
