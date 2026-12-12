use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media;
use steamreplay_core::media::Analysis;
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths, ProgressFn};
use steamreplay_core::media::laughter::{self, SoundCurves, model::Model, sounds};
use steamreplay_core::signals::{Signals, Sources};
use steamreplay_core::transcript::{Transcript, Word};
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
    sounds: Step,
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

/// The warm-up: waveform, sounds (laughter, shout and crash from one pass), then transcript, each skipped when its cache is valid. Caches
/// are the app's own files, so the app opens a warmed-up recording instantly. A failing step ends
/// the call with its name in front of the message; earlier steps keep their caches.
pub fn analyze(env: &Env, recording: &str, threads: Option<usize>) -> CliResult<Analyzed> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "analyze")?;
    let work = Work::new(env, &settings, detail, threads)?;
    let (waveform, _) = step("waveform", || work.waveform())?;
    let (sounds, _) = step("sounds", || work.sounds())?;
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
        steps: Steps { waveform, sounds, transcript },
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
    /// The waveform, from the cache or made now; also whether the cache was used (first), for [`step`].
    pub(super) fn waveform(&self) -> Result<(bool, Analysis), AppError> {
        let dir = self.env.cache_root.join(app::WAVEFORM_CACHE_DIR);
        if let Some(a) = media::load_cached(&dir, &self.detail) {
            return Ok((true, a));
        }
        let paths: FfmpegPaths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
        let a = self.runtime.block_on(media::analyze(
            &paths,
            &dir,
            &self.detail,
            progress("waveform"),
            &CancellationToken::new(),
        ))?;
        Ok((false, a))
    }

    /// The laugh, shout and crash curves. Cached only when both the laughter file and the sounds
    /// file are valid; otherwise one pass rewrites both.
    pub(super) fn sounds(&self) -> Result<(bool, SoundCurves), AppError> {
        let detail = &self.detail;
        let (first, last) = (detail.chunks.first, detail.chunks.last);
        let id = &detail.summary.id;
        let laugh_path = laughter::cache_path(&self.env.cache_root.join(app::LAUGHTER_CACHE_DIR), id, first, last);
        let sounds_path = sounds::cache_path(&self.env.cache_root.join(app::SOUNDS_CACHE_DIR), id, first, last);
        if let (Some(laugh), Some(s)) = (laughter::load(&laugh_path), sounds::load(&sounds_path)) {
            return Ok((true, SoundCurves { laugh, shout: s.shout, crash: s.crash }));
        }
        let model_path = app::find_model_in(laughter::MODEL_FILE, self.models_dir.as_deref(), None)?;
        let model = Arc::new(Model::load(&model_path)?);
        let paths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
        let curves = self.runtime.block_on(laughter::analyze_sounds(
            &paths,
            &detail.summary.dir,
            &detail.chunks,
            media::segment_s(detail),
            model,
            self.threads,
            progress("sounds"),
            &CancellationToken::new(),
        ))?;
        laughter::save(&laugh_path, &curves.laugh)?;
        sounds::save(&sounds_path, &(&curves).into())?;
        Ok((false, curves))
    }

    /// The recording's signals and transcript, each cache made first when missing (in `analyze`'s
    /// order: waveform, sounds, transcript), each failure named after its step.
    pub(super) fn signals(&self) -> Result<(Signals, Transcript), AppError> {
        let (_, waveform) = self.waveform().map_err(|e| e.prefixed("waveform"))?;
        let (_, curves) = self.sounds().map_err(|e| e.prefixed("sounds"))?;
        let (transcript, _) = self.load_or_transcribe().map_err(|e| e.prefixed("transcript"))?;
        let words: Vec<&Word> = transcript.segments.iter().flat_map(|s| &s.words).collect();
        let signals = Signals::new(&Sources {
            duration_s: media::duration_s(&self.detail),
            level0: waveform.pyramid.level0(),
            gaps: &waveform.gaps,
            laugh: &curves.laugh,
            shout: &curves.shout,
            crash: &curves.crash,
            words: &words,
            markers: &self.detail.markers,
        });
        Ok((signals, transcript))
    }
}
