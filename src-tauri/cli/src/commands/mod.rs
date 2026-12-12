//! One module per command. Each takes its parsed arguments and the [`Env`] and returns something
//! serialisable, or a [`CliError`](crate::CliError).

mod analyze;
mod context;
mod frames;
mod highlights;
mod info;
mod recordings;
mod scores;
mod transcript;

use std::path::PathBuf;

use steamreplay_core::app::Settings;
use steamreplay_core::error::AppError;
use steamreplay_core::media::laughter;
use steamreplay_core::steam::locate::{self, Discovery};
use steamreplay_core::steam::recordings::{self as core_recordings, SessionDetail, SessionSummary};

use crate::{CliError, CliResult, Env};

pub use analyze::analyze;
pub use context::context;
pub use frames::frames;
pub use highlights::{list as highlights_list, suggest as highlights_suggest};
pub use info::info;
pub use recordings::{RecordingsArgs, recordings};
pub use scores::scores;
pub use transcript::transcript;

/// The recording with this id, or `notFound`. Shared by every command that works on one recording.
pub(crate) fn find_recording(env: &Env, settings: &Settings, id: &str) -> Result<SessionSummary, AppError> {
    Ok(find_detail(env, settings, id)?.summary)
}

/// Like [`find_recording`], with the chunk inventory and the rest of the detail.
pub(crate) fn find_detail(env: &Env, settings: &Settings, id: &str) -> Result<SessionDetail, AppError> {
    let found = discover(env, settings);
    let names = locate::read_game_names(&found.steam_roots);
    core_recordings::get_session(&found.accounts, &names, id)
}

/// The Steam installs and recording accounts the app would see. With `recordingsRootOverride`
/// set, that folder is the only account, as in the app.
pub(crate) fn discover(env: &Env, settings: &Settings) -> Discovery {
    locate::discover(&env.steam_candidates, settings.recordings_root_override.as_deref())
}

/// The async runtime the commands that run the media pipelines block on.
pub(crate) fn runtime() -> Result<tokio::runtime::Runtime, AppError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| AppError::Io(format!("could not start the async runtime: {e}")))
}

/// `--threads`, or the default. Zero is a `usage` error.
pub(crate) fn threads_or_default(threads: Option<usize>) -> CliResult<usize> {
    match threads {
        Some(0) => Err(CliError::Usage("--threads must be at least 1".into())),
        Some(n) => Ok(n),
        None => Ok(laughter::default_threads()),
    }
}

/// `invalid` unless the recording has chunks left; `action` completes "has no chunks left to …".
pub(crate) fn ensure_chunks(detail: &SessionDetail, action: &str) -> CliResult<()> {
    if detail.chunks.count == 0 {
        return Err(CliError::Invalid(format!("{} has no chunks left to {action}", detail.summary.id)));
    }
    Ok(())
}

/// A step's result and whether it came from a valid cache instead of being made now.
pub(crate) struct Cached<T> {
    pub cached: bool,
    pub value: T,
}

/// What the media-heavy commands (`analyze`, `transcript`, `context`) work with: one recording and the
/// settings and runtime its steps share.
pub(crate) struct Work<'a> {
    pub env: &'a Env,
    pub detail: SessionDetail,
    pub runtime: tokio::runtime::Runtime,
    pub ffmpeg_dir: Option<PathBuf>,
    pub asr_dir: Option<PathBuf>,
    pub models_dir: Option<PathBuf>,
    pub threads: usize,
}

impl<'a> Work<'a> {
    pub fn new(env: &'a Env, settings: &Settings, detail: SessionDetail, threads: usize) -> Result<Self, AppError> {
        Ok(Self {
            env,
            detail,
            runtime: runtime()?,
            ffmpeg_dir: settings.ffmpeg_dir.clone(),
            asr_dir: settings.asr_models_dir.clone(),
            models_dir: settings.models_dir.clone(),
            threads,
        })
    }
}
