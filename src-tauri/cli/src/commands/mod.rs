//! One module per command. Each takes its parsed arguments and the [`Env`] and returns something
//! serialisable, or a [`CliError`](crate::CliError).

mod analyze;
mod highlights;
mod info;
mod recordings;
mod transcript;

use steamreplay_core::app::Settings;
use steamreplay_core::error::AppError;
use steamreplay_core::steam::locate::{self, Discovery};
use steamreplay_core::steam::recordings::{self as core_recordings, SessionDetail, SessionSummary};

use crate::Env;

pub use analyze::analyze;
pub use highlights::{list as highlights_list, suggest as highlights_suggest};
pub use info::info;
pub use recordings::{RecordingsArgs, recordings};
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
