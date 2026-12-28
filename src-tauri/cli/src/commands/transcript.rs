use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::error::AppError;
use steamreplay_core::media;
use steamreplay_core::media::listen::Listen;
use steamreplay_core::speakers::{self, Speakers};
use steamreplay_core::transcript::{self, Transcript};
use tokio_util::sync::CancellationToken;

use super::{Cached, Work, ensure_chunks, find_detail, threads_or_default};
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Transcribed {
    recording: String,
    cached: bool,
    transcript: Transcript,
}

/// A recording's transcript, from the cache or made now (and then cached). With a range, only the
/// segments overlapping it; times are seconds from the recording's start. In a recording with separate
/// Tracks each segment is one line with its `track` and `speaker`: the "You are" Person or `Recorder` on
/// the Mic, a cached Speaker guess, if there is one, on Voice.
pub fn transcript(
    env: &Env,
    recording: &str,
    from: Option<f64>,
    to: Option<f64>,
    threads: Option<usize>,
) -> CliResult<Transcribed> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "transcribe")?;
    let duration = media::duration_s(&detail);
    let (from, to) = (from.unwrap_or(0.0), to.unwrap_or(duration));
    if !(from >= 0.0 && from < to && to <= duration) {
        return Err(CliError::Usage(format!(
            "--from {from} and --to {to} must satisfy 0 <= from < to <= {duration} (the recording's length in seconds)"
        )));
    }
    let work = Work::new(env, &settings, detail, threads)?;
    let Cached { cached, value: mut full } = work.load_or_transcribe()?;
    full.duration_s = media::round_s(full.duration_s);
    if full.has_tracks() {
        let guesses = work.cached_guesses(&full);
        full.name_speakers(&Speakers { you: settings.you_are.as_ref(), guesses: guesses.as_ref() });
    }
    Ok(Transcribed { recording: work.detail.summary.id.clone(), cached, transcript: full.overlapping(from, to) })
}

impl Work<'_> {
    /// The Speaker guesses cached for `transcript`; never calls Fireshare.
    pub(super) fn cached_guesses(&self, transcript: &Transcript) -> Option<speakers::Guesses> {
        let (id, chunks) = (&self.detail.summary.id, &self.detail.chunks);
        speakers::load(&speakers::cache_for(&self.env.cache_root, id, chunks), transcript)
    }

    /// The Recording transcript: each sound it is made of from its cache, or transcribed now and cached
    /// after its complete run. Cached only when all of them were.
    pub(super) fn load_or_transcribe(&self) -> Result<Cached<Transcript>, AppError> {
        let mut all = Cached { cached: true, value: Vec::new() };
        for &listen in Listen::for_speech(&self.detail) {
            let one = self.load_or_transcribe_one(listen)?;
            all.cached &= one.cached;
            all.value.push(one.value);
        }
        Ok(Cached { cached: all.cached, value: transcript::of_sounds(all.value) })
    }

    fn load_or_transcribe_one(&self, listen: Listen) -> Result<Cached<Transcript>, AppError> {
        let path = transcript::cache_file(&self.env.cache_root, &self.detail, listen);
        self.load_or_make(
            || transcript::load(&path),
            || {
                let t = self.runtime.block_on(transcript::transcribe(
                    &self.detail,
                    listen,
                    self.ffmpeg_dir.as_deref(),
                    self.asr_dir.as_deref(),
                    self.threads,
                    &CancellationToken::new(),
                ))?;
                transcript::save(&path, &t)?;
                Ok(t)
            },
        )
    }
}
