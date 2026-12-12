use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media;
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths, ProgressFn};
use steamreplay_core::media::laughter::{self, model::Model};
use tokio_util::sync::CancellationToken;

use super::{Work, ensure_chunks, find_detail, threads_or_default};
use crate::{CliResult, Env};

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

/// The warm-up: waveform, laughter, then transcript, each skipped when its cache is valid. Caches
/// are the app's own files, so the app opens a warmed-up recording instantly. A failing step ends
/// the call with its name in front of the message; earlier steps keep their caches.
pub fn analyze(env: &Env, recording: &str, threads: Option<usize>) -> CliResult<Analyzed> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "analyze")?;
    let work = Work::new(env, &settings, detail, threads)?;
    let (waveform, ()) = step("waveform", || work.waveform())?;
    let (laughter, ()) = step("laughter", || work.laughter())?;
    let (timed, made) = step("transcript", || work.load_or_transcribe().map(|(t, cached)| (cached, t)))?;
    let transcript = TranscriptStep {
        cached: timed.cached,
        seconds: timed.seconds,
        words: made.word_count(),
        speech_s: made.speech_s,
    };
    Ok(Analyzed {
        recording: work.detail.summary.id.clone(),
        duration_s: media::round_s(media::duration_s(&work.detail)),
        steps: Steps { waveform, laughter, transcript },
    })
}

/// Runs one step, timing it and naming it in its error. `run` returns whether the cache was used
/// and the step's result.
fn step<T>(name: &str, run: impl FnOnce() -> Result<(bool, T), AppError>) -> Result<(Step, T), AppError> {
    log::info!("{name}: start");
    let t = Instant::now();
    let (cached, value) = run().map_err(|e| e.prefixed(name))?;
    let seconds = t.elapsed().as_secs_f64();
    log::info!("{name}: {} in {seconds:.1} s", if cached { "cached" } else { "done" });
    Ok((Step { cached, seconds }, value))
}

fn progress(name: &'static str) -> ProgressFn {
    Arc::new(move |fraction| log::debug!("{name}: {:.0} %", fraction * 100.0))
}

impl Work<'_> {
    /// Whether the cache was used (first), for [`step`].
    fn waveform(&self) -> Result<(bool, ()), AppError> {
        let dir = self.env.cache_root.join(app::WAVEFORM_CACHE_DIR);
        if media::load_cached(&dir, &self.detail).is_some() {
            return Ok((true, ()));
        }
        let paths: FfmpegPaths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
        self.runtime.block_on(media::analyze(
            &paths,
            &dir,
            &self.detail,
            progress("waveform"),
            &CancellationToken::new(),
        ))?;
        Ok((false, ()))
    }

    fn laughter(&self) -> Result<(bool, ()), AppError> {
        let detail = &self.detail;
        let (first, last) = (detail.chunks.first, detail.chunks.last);
        let path =
            laughter::cache_path(&self.env.cache_root.join(app::LAUGHTER_CACHE_DIR), &detail.summary.id, first, last);
        if laughter::load(&path).is_some() {
            return Ok((true, ()));
        }
        let model = Arc::new(Model::load(&app::find_model(laughter::MODEL_FILE, None)?)?);
        let paths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
        let curve = self.runtime.block_on(laughter::analyze(
            &paths,
            &detail.summary.dir,
            &detail.chunks,
            media::segment_s(detail),
            model,
            self.threads,
            progress("laughter"),
            &CancellationToken::new(),
        ))?;
        laughter::save(&path, &curve)?;
        Ok((false, ()))
    }
}
