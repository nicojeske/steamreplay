//! One module per command. Each takes its parsed arguments and the [`Env`] and returns something
//! serialisable, or a [`CliError`](crate::CliError).

mod info;

use std::path::PathBuf;

use steamreplay_core::app::Settings;
use steamreplay_core::steam::locate::{self, SteamAccount};

use crate::Env;

pub use info::info;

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
