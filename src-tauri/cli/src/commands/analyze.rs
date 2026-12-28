use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media;
use steamreplay_core::media::Analysis;
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths, ProgressFn};
use steamreplay_core::media::laughter::{self, SoundCurves, model::Model};
use steamreplay_core::media::listen::Listen;
use steamreplay_core::signals::{Signals, Sources};
use steamreplay_core::speakers::{self, Guesses, Skip};
use steamreplay_core::transcript::{Transcript, Word};
use tokio_util::sync::CancellationToken;

use super::{Cached, Work, ensure_chunks, find_detail, threads_or_default};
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
    speakers: SpeakersStep,
}

/// `{cached, seconds, lines, named}`, or `{skipped, message}` when Fireshare isn't connected or
/// doesn't answer.
#[derive(Serialize)]
#[serde(untagged)]
enum SpeakersStep {
    #[serde(rename_all = "camelCase")]
    Fetched {
        cached: bool,
        seconds: f64,
        /// Lines sent (lines of at least 1.5 s).
        lines: usize,
        /// Lines with a Speaker guess.
        named: usize,
    },
    Skipped {
        skipped: &'static str,
        message: String,
    },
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

/// The warm-up: waveform, sounds (laughter, shout and crash from one pass), transcript, then
/// Speaker guesses, each skipped when its cache is valid (`refetch_speakers`: the guesses are
/// fetched anyway). Caches are the app's own files, so the app opens a warmed-up recording
/// instantly. A failing step ends the call with its name in front of the message; earlier steps
/// keep their caches. Fireshare not answering skips the `speakers` step but never fails the call.
pub fn analyze(env: &Env, recording: &str, threads: Option<usize>, refetch_speakers: bool) -> CliResult<Analyzed> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "analyze")?;
    let work = Work::new(env, &settings, detail, threads)?;
    let (waveform, _) = step("waveform", || work.waveform())?;
    let (sounds, _) = step("sounds", || work.sounds())?;
    let (timed, made) = step("transcript", || work.load_or_transcribe())?;
    let transcript = TranscriptStep {
        cached: timed.cached,
        seconds: timed.seconds,
        words: made.word_count(),
        speech_s: made.speech_s,
    };
    let (timed, fetched) = step("speakers", || work.speakers(&settings, &made, refetch_speakers))?;
    let speakers = match fetched {
        Ok(g) => SpeakersStep::Fetched {
            cached: timed.cached,
            seconds: timed.seconds,
            lines: g.lines.len(),
            named: g.named(),
        },
        Err(skip) => {
            log::warn!("speakers: skipped, {}", skip.message());
            SpeakersStep::Skipped { skipped: skip.reason(), message: skip.message() }
        }
    };
    Ok(Analyzed {
        recording: work.detail.summary.id.clone(),
        duration_s: media::duration_s(&work.detail),
        steps: Steps { waveform, sounds, transcript, speakers },
    })
}

/// Runs one step, timing it and naming it in its error.
fn step<T>(name: &str, run: impl FnOnce() -> Result<Cached<T>, AppError>) -> Result<(Step, T), AppError> {
    log::info!("{name}: start");
    let t = Instant::now();
    let Cached { cached, value } = run().map_err(|e| e.prefixed(name))?;
    let seconds = t.elapsed().as_secs_f64();
    log::info!("{name}: {} in {seconds:.1} s", if cached { "cached" } else { "done" });
    Ok((Step { cached, seconds }, value))
}

fn progress(name: &'static str) -> ProgressFn {
    Arc::new(move |fraction| log::debug!("{name}: {:.0} %", fraction * 100.0))
}

impl Work<'_> {
    /// The waveform, from the cache or made now.
    pub(super) fn waveform(&self) -> Result<Cached<Analysis>, AppError> {
        let dir = self.env.cache_root.join(app::WAVEFORM_CACHE_DIR);
        self.load_or_make(
            || media::load_cached(&dir, &self.detail, Listen::Mix),
            || {
                let paths: FfmpegPaths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
                self.runtime.block_on(media::analyze(
                    &paths,
                    &dir,
                    &self.detail,
                    Listen::Mix,
                    progress("waveform"),
                    &CancellationToken::new(),
                ))
            },
        )
    }

    /// The laugh, shout and crash curves. Where the crashes are looked for elsewhere than the laughs
    /// ([`Listen::for_crashes`]), that takes a second pass.
    pub(super) fn sounds(&self) -> Result<Cached<SoundCurves>, AppError> {
        let mut sounds = self.sound_pass(Listen::for_sounds(&self.detail))?;
        if let Some(listen) = Listen::for_crashes(&self.detail) {
            let crashes = self.sound_pass(listen)?;
            sounds.value.crash = crashes.value.crash;
            sounds.cached &= crashes.cached;
        }
        Ok(sounds)
    }

    /// The curves of one pass over `listen`. Cached only when both the laughter file and the sounds file
    /// are valid; otherwise one pass rewrites both.
    fn sound_pass(&self, listen: Listen) -> Result<Cached<SoundCurves>, AppError> {
        let detail = &self.detail;
        let files = laughter::Files::heard_in(&self.env.cache_root, detail, listen);
        let make = || {
            let model_path = app::find_model_in(laughter::MODEL_FILE, self.models_dir.as_deref())?;
            let model = Arc::new(Model::load(&model_path)?);
            let paths = ffmpeg::locate(self.ffmpeg_dir.as_deref())?;
            self.runtime.block_on(laughter::analyze_sounds(
                &paths,
                &detail.summary.dir,
                &detail.chunks,
                media::segment_s(detail),
                listen,
                &files,
                model,
                self.threads,
                progress("sounds"),
                &CancellationToken::new(),
            ))
        };
        self.load_or_make(|| files.load(), make)
    }

    /// The Speaker guesses for `transcript`, from the cache or fetched from Fireshare now (also
    /// when `refetch`), or why they couldn't be fetched.
    fn speakers(
        &self,
        settings: &Settings,
        transcript: &Transcript,
        refetch: bool,
    ) -> Result<Cached<Result<Guesses, Skip>>, AppError> {
        let detail = &self.detail;
        let path = speakers::cache_for(&self.env.cache_root, &detail.summary.id, &detail.chunks);
        let load = || if refetch { None } else { speakers::load(&path, transcript).map(Ok) };
        let Some(conn) = settings.fireshare() else {
            // Nothing can be made, so no lock to wait for: valid guesses, or the skip.
            return Ok(match load() {
                Some(value) => Cached { cached: true, value },
                None => Cached { cached: false, value: Err(Skip::NotConnected) },
            });
        };
        let fetch = || {
            self.runtime.block_on(speakers::fetch(
                Some(&conn),
                self.env.fireshare_timeout,
                detail,
                transcript,
                self.ffmpeg_dir.as_deref(),
                &path,
                &CancellationToken::new(),
            ))
        };
        self.load_or_make(load, fetch)
    }

    /// The recording's signals and transcript, each cache made first when missing (in `analyze`'s
    /// order: waveform, sounds, transcript), each failure named after its step.
    pub(super) fn signals(&self) -> Result<(Signals, Transcript), AppError> {
        let waveform = self.waveform().map_err(|e| e.prefixed("waveform"))?.value;
        let curves = self.sounds().map_err(|e| e.prefixed("sounds"))?.value;
        let transcript = self.load_or_transcribe().map_err(|e| e.prefixed("transcript"))?.value;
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
