//! One module per command. Each takes its parsed arguments and the [`Env`] and returns something
//! serialisable, or a [`CliError`](crate::CliError).

mod highlights;
mod info;
mod recordings;

use std::path::PathBuf;

use steamreplay_core::app::Settings;
use steamreplay_core::error::AppError;
use steamreplay_core::steam::locate::{self, SteamAccount};
use steamreplay_core::steam::recordings::{self as core_recordings, SessionSummary};

use crate::Env;

pub use highlights::{list as highlights_list, suggest as highlights_suggest};
pub use info::info;
pub use recordings::{RecordingsArgs, recordings};

/// The recording with this id, or `notFound`. Shared by every command that works on one recording.
pub(crate) fn find_recording(env: &Env, settings: &Settings, id: &str) -> Result<SessionSummary, AppError> {
    let found = discover(env, settings);
    let names = locate::read_game_names(&found.steam_roots);
    Ok(core_recordings::get_session(&found.accounts, &names, id)?.summary)
}

/// The Steam installs and recording accounts the app would see. With `recordingsRootOverride`
/// set, that folder is the only account, as in the app.
pub(crate) struct Discovery {
    pub steam_roots: Vec<PathBuf>,
    pub accounts: Vec<SteamAccount>,
}

pub(crate) fn discover(env: &Env, settings: &Settings) -> Discovery {
    let steam_roots = locate::steam_roots(&locate::check_roots(&env.steam_candidates));
    let accounts = locate::discover_accounts(&steam_roots, settings.recordings_root_override.as_deref());
    Discovery { steam_roots, accounts }
}
