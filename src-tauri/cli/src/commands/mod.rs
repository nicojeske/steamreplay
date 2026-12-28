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

use std::cell::OnceCell;
use std::fs::{self, File, TryLockError};
use std::path::PathBuf;

use steamreplay_core::app::{self, Settings};
use steamreplay_core::error::AppError;
use steamreplay_core::media::laughter;
use steamreplay_core::steam::locate::{self, Discovery};
use steamreplay_core::steam::recordings::{self as core_recordings, SessionDetail, SessionSummary};
use steamreplay_core::stored_ranges;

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
    let detail = core_recordings::get_session(&found.accounts, &names, id, env.zone)?;
    stored_ranges::migrate(&env.data_dir, &detail.summary);
    Ok(detail)
}

/// What to add to the caller's times to get `recording`'s times now. `offset_s` is the `offsetS` of the
/// `context` call whose pages the times come from: the recording may have been trimmed since. Without
/// one they are times of now.
pub(crate) fn since_pages(recording: &SessionSummary, offset_s: Option<f64>) -> f64 {
    offset_s.map_or(0.0, |then| then - recording.offset_s)
}

/// `usage` unless `t` seconds, a time of now that the caller gave as `flag`, is not before the footage.
pub(crate) fn ensure_not_trimmed(t: f64, by_s: f64, flag: &str) -> CliResult<()> {
    if by_s != 0.0 && t < 0.0 {
        return Err(CliError::Usage(format!("{flag} is in footage that was trimmed since the pages were written")));
    }
    Ok(())
}

/// The Steam installs, Nightcap's root and the recording accounts the app would see. With `recordingsRootOverride`
/// set, that folder is the only account, as in the app.
pub(crate) fn discover(env: &Env, settings: &Settings) -> Discovery {
    locate::discover(
        &env.steam_candidates,
        env.nightcap_pointer.as_deref(),
        settings.recordings_root_override.as_deref(),
    )
}

/// The async runtime the commands that run the media pipelines block on.
pub(crate) fn runtime() -> Result<tokio::runtime::Runtime, AppError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| AppError::Io(format!("could not start the async runtime: {e}").into()))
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

/// What the media-heavy commands (`analyze`, `transcript`, `context`, `scores`) work with: one recording and the
/// settings and runtime its steps share.
pub(crate) struct Work<'a> {
    pub env: &'a Env,
    pub detail: SessionDetail,
    pub runtime: tokio::runtime::Runtime,
    pub ffmpeg_dir: Option<PathBuf>,
    pub asr_dir: Option<PathBuf>,
    pub models_dir: Option<PathBuf>,
    pub threads: usize,
    /// The recording's cache lock, taken when the first missing cache is made and held until the
    /// work is dropped (see [`Work::load_or_make`]).
    cache_lock: OnceCell<File>,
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
            cache_lock: OnceCell::new(),
        })
    }

    /// A cache's value from `load`, or made by `make` when it is missing. Making takes the
    /// recording's cache lock first, so another process making the same caches is waited for, and
    /// the cache it made is loaded instead (`cached: true`). A valid cache is read without the lock.
    pub fn load_or_make<T>(
        &self,
        load: impl Fn() -> Option<T>,
        make: impl FnOnce() -> Result<T, AppError>,
    ) -> Result<Cached<T>, AppError> {
        if let Some(value) = load() {
            return Ok(Cached { cached: true, value });
        }
        self.lock_caches()?;
        if let Some(value) = load() {
            return Ok(Cached { cached: true, value });
        }
        Ok(Cached { cached: false, value: make()? })
    }

    /// Takes the recording's cache lock unless this work holds it already, waiting while another
    /// process holds it. An OS lock, so a killed holder frees it; the file it leaves is harmless.
    fn lock_caches(&self) -> Result<(), AppError> {
        if self.cache_lock.get().is_some() {
            return Ok(());
        }
        let id = &self.detail.summary.id;
        let path = app::cache_lock_path(&self.env.cache_root, id);
        let context = || format!("could not lock the caches of {id} ({})", path.display());
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| AppError::io(context(), e))?;
        }
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .map_err(|e| AppError::io(context(), e))?;
        match file.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                log::info!("waiting for another process making the caches of {id}");
                file.lock().map_err(|e| AppError::io(context(), e))?;
            }
            Err(TryLockError::Error(e)) => return Err(AppError::io(context(), e)),
        }
        let _ = self.cache_lock.set(file);
        Ok(())
    }
}
