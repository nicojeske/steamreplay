use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media;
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
/// segments overlapping it; times are seconds from the recording's start.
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
    Ok(Transcribed { recording: work.detail.summary.id.clone(), cached, transcript: full.overlapping(from, to) })
}

impl Work<'_> {
    /// The cached transcript, or a new one that is cached after its complete run.
    pub(super) fn load_or_transcribe(&self) -> Result<Cached<Transcript>, AppError> {
        let detail = &self.detail;
        let dir = self.env.cache_root.join(app::TRANSCRIPT_CACHE_DIR);
        let path = transcript::cache_path(&dir, &detail.summary.id, detail.chunks.first, detail.chunks.last);
        self.load_or_make(
            || transcript::load(&path),
            || {
                let t = self.runtime.block_on(transcript::transcribe(
                    detail,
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
