//! The Fireshare settings: server URL, API token, the Fireshare game last chosen for each game
//! and the people last approved with. Commands go through here and never name a settings key. Also
//! builds the [`Client`] from them, and holds the connection the user is approving in the browser.

use std::collections::HashMap;

use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

use super::{Client, ConnectInfo, FireshareConfig, client, connect};
use crate::settings::{read, write};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::steam::appid;
use steamreplay_core::steam::recordings::SessionSummary;

const URL_KEY: &str = "fireshareUrl";
const TOKEN_KEY: &str = "fireshareToken";
/// The remembered games by the game's name, as versions up to 0.15 kept them. Read when the appid has
/// none, so that an entry whose Recording was never seen still applies once it is.
const GAMES_BY_NAME_KEY: &str = "fireshareGameMap";
/// The remembered games by 32-bit appid ([`appid::settings_appid`]); `null`: forgotten.
const GAMES_BY_APP_KEY: &str = "fireshareGameByApp";
const LAST_PEOPLE_KEY: &str = "fireshareLastPeople";

fn url(app: &AppHandle) -> Option<String> {
    read::<String>(app, URL_KEY).filter(|u| !u.is_empty())
}

fn token(app: &AppHandle) -> Option<String> {
    read::<String>(app, TOKEN_KEY).filter(|t| !t.is_empty())
}

/// A client for the connected server; an error when the URL or the token is missing.
pub fn client(app: &AppHandle) -> AppResult<Client> {
    match url(app).zip(token(app)) {
        Some((url, token)) => Client::new(&url, &token),
        None => Err(AppError::Fireshare("Fireshare is not connected. Connect it in Settings → Fireshare.".into())),
    }
}

/// The server and whether a token is stored.
pub fn get(app: &AppHandle) -> FireshareConfig {
    FireshareConfig { url: url(app), has_token: token(app).is_some() }
}

/// `url`: `None` or empty clears it. `token`: `None` keeps the stored one for the same `url`, `""` removes it.
/// Another server never gets the token of the one before.
pub fn set(app: &AppHandle, url: Option<String>, token: Option<String>) -> AppResult<FireshareConfig> {
    let url = match url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) => Some(client::normalize_url(u)?),
        None => None,
    };
    let token = token.or_else(|| (url != self::url(app)).then(String::new));
    // The old token goes before the new address comes, so that no call pairs them.
    if token.is_some() {
        write::<String>(app, TOKEN_KEY, None)?;
    }
    write(app, URL_KEY, url)?;
    if let Some(t) = token {
        let t = t.trim().to_owned();
        write(app, TOKEN_KEY, (!t.is_empty()).then_some(t))?;
    }
    Ok(get(app))
}

/// The connection the user is approving in the browser. The device code stays in Rust.
static PENDING: std::sync::Mutex<Option<connect::Pending>> = std::sync::Mutex::new(None);

/// Starts connecting to the server at `url`. The user approves `verification_url` in the browser;
/// [`connect_wait`] then collects the token. A server connected before stays the connected one until
/// then: its token must not go to `url`. Without one, `url` is stored, also if the start failed.
pub async fn connect_start(app: &AppHandle, url: &str) -> AppResult<ConnectInfo> {
    let url = client::normalize_url(url)?;
    let started = connect::start(&url, &connect::client_name()).await;
    if token(app).is_none() {
        write(app, URL_KEY, Some(url))?;
    }
    let pending = started?;
    let info = ConnectInfo { user_code: pending.user_code.clone(), verification_url: pending.verification_url.clone() };
    *PENDING.lock().expect("connect lock") = Some(pending);
    Ok(info)
}

/// Waits for the approval of the started connection and stores its server and token, replacing the
/// ones before; the old token is revoked on its own server. Returns the user name.
pub async fn connect_wait(app: &AppHandle, cancel: &CancellationToken) -> AppResult<String> {
    let pending = PENDING
        .lock()
        .expect("connect lock")
        .clone()
        .ok_or_else(|| AppError::Fireshare("No connection was started. Click Connect again.".into()))?;
    let connected = connect::wait(&pending, cancel).await?;
    PENDING.lock().expect("connect lock").take();
    if let Ok(old) = self::client(app)
        && let Err(e) = old.revoke().await
    {
        log::warn!("could not revoke the previous Fireshare token: {}", e.full());
    }
    write::<String>(app, TOKEN_KEY, None)?;
    write(app, URL_KEY, Some(pending.base.clone()))?;
    write(app, TOKEN_KEY, Some(connected.secret))?;
    log::info!("connected to {} as {}", pending.base, connected.username);
    Ok(connected.username)
}

/// Deletes the token on the server (best effort) and forgets it. The URL stays.
pub async fn disconnect(app: &AppHandle) -> AppResult<FireshareConfig> {
    if let Ok(client) = self::client(app)
        && let Err(e) = client.revoke().await
    {
        log::warn!("could not revoke the Fireshare token: {}", e.full());
    }
    write::<String>(app, TOKEN_KEY, None)?;
    Ok(get(app))
}

#[derive(Debug, Default, PartialEq)]
struct Games {
    by_app: HashMap<u32, Option<u32>>,
    by_name: HashMap<String, u32>,
}

impl Games {
    fn load(app: &AppHandle) -> Self {
        Self {
            by_app: read(app, GAMES_BY_APP_KEY).unwrap_or_default(),
            by_name: read(app, GAMES_BY_NAME_KEY).unwrap_or_default(),
        }
    }

    fn remembered(&self, name: &str, appid: Option<u32>) -> Option<u32> {
        match appid.and_then(|a| self.by_app.get(&a)) {
            Some(game) => *game,
            None => self.by_name.get(name).copied(),
        }
    }

    /// Without an appid the name is all there is to keep it by.
    fn set(&mut self, name: String, appid: Option<u32>, game: Option<u32>) {
        match (appid, game) {
            (Some(a), _) => {
                self.by_app.insert(a, game);
            }
            (None, Some(g)) => {
                self.by_name.insert(name, g);
            }
            (None, None) => {
                self.by_name.remove(&name);
            }
        }
    }

    /// Gives every appid that a by-name entry stands for that entry, unless it has its own: the id
    /// in an "App <id>" name, and the appids of the `seen` recordings (name, appid) called so.
    /// Where two entries stand for one appid, an "App <id>" one wins over a name, and of two such
    /// the one with the 32-bit id. The by-name entries stay. True when something was added.
    fn migrate(&mut self, seen: &[(&str, u32)]) -> bool {
        let before = self.by_app.len();
        let id_in = |name: &str| name.strip_prefix("App ").and_then(|id| id.parse::<u64>().ok());
        let mut entries: Vec<_> = self.by_name.iter().collect();
        entries.sort_by_key(|(name, _)| (id_in(name).map_or(2, |id| u8::from(u32::try_from(id).is_err())), *name));
        for (name, game) in entries {
            let in_name = id_in(name).map(appid::settings_appid);
            let of_recordings = seen.iter().filter(|(n, _)| n == name).map(|(_, a)| *a);
            for a in in_name.into_iter().chain(of_recordings) {
                self.by_app.entry(a).or_insert(Some(*game));
            }
        }
        self.by_app.len() != before
    }
}

/// The Fireshare game last chosen for the game of `recording`, called `name`.
pub fn game(app: &AppHandle, name: &str, recording: Option<&str>) -> Option<u32> {
    Games::load(app).remembered(name, recording.and_then(appid::of_session_id))
}

/// Remembers `game_id` for the game of `recording`, called `name`; `None` forgets it.
pub fn set_game(app: &AppHandle, name: String, recording: Option<&str>, game_id: Option<u32>) -> AppResult<()> {
    let mut games = Games::load(app);
    games.set(name, recording.and_then(appid::of_session_id), game_id);
    write(app, GAMES_BY_APP_KEY, Some(games.by_app))?;
    write(app, GAMES_BY_NAME_KEY, Some(games.by_name))
}

/// Keys the games remembered by name by appid as well, as far as `sessions` tell them.
pub fn migrate_games(app: &AppHandle, sessions: &[SessionSummary]) -> AppResult<()> {
    let mut games = Games::load(app);
    let seen: Vec<_> =
        sessions.iter().filter_map(|s| Some((s.game_name.as_str(), appid::of_app_id(&s.app_id)?))).collect();
    if games.migrate(&seen) {
        write(app, GAMES_BY_APP_KEY, Some(games.by_app))?;
    }
    Ok(())
}

/// The Fireshare tag names of the last approval with Fireshare connected; they start ticked in the
/// next approve picker.
pub fn last_people(app: &AppHandle) -> Vec<String> {
    read::<Vec<String>>(app, LAST_PEOPLE_KEY).unwrap_or_default()
}

pub fn set_last_people(app: &AppHandle, people: Vec<String>) -> AppResult<()> {
    write(app, LAST_PEOPLE_KEY, Some(people))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A shortcut's appid, and the "App <id>" name Steam's Recordings of it have.
    const SHORTCUT: u32 = 4_064_472_163;
    const STEAM_NAME: &str = "App 17456775015620935680";

    fn by_name(entries: &[(&str, u32)]) -> Games {
        Games { by_name: entries.iter().map(|(n, g)| ((*n).to_owned(), *g)).collect(), ..Games::default() }
    }

    #[test]
    fn a_game_chosen_for_one_name_of_an_appid_applies_to_the_other() {
        let mut games = Games::default();
        games.set(STEAM_NAME.into(), Some(SHORTCUT), Some(14));
        assert_eq!(games.remembered("Goblin Tunnels", Some(SHORTCUT)), Some(14));
        games.set("Goblin Tunnels".into(), Some(SHORTCUT), Some(3));
        assert_eq!(games.remembered(STEAM_NAME, Some(SHORTCUT)), Some(3));
    }

    #[test]
    fn migrating_takes_the_appid_from_an_app_name_and_from_the_recordings() {
        let mut games = by_name(&[(STEAM_NAME, 14), ("Palworld", 9), ("Bodycam", 13)]);
        // Two appids are called Palworld; no recording is called Bodycam.
        assert!(games.migrate(&[("Palworld", 1_623_730), ("Palworld", 77)]));
        assert_eq!(games.by_app, HashMap::from([(SHORTCUT, Some(14)), (1_623_730, Some(9)), (77, Some(9))]));
        assert_eq!(games.by_name.len(), 3, "nothing is dropped");
        assert_eq!(games.remembered("Goblin Tunnels", Some(SHORTCUT)), Some(14));
    }

    #[test]
    fn of_two_old_entries_for_one_appid_the_one_with_the_id_wins_the_32_bit_one_first() {
        let appid_name = format!("App {SHORTCUT}");
        let seen = [("Goblin Tunnels", SHORTCUT)];
        // Again and again: the order of a map is another one each time.
        for _ in 0..50 {
            let mut games = by_name(&[("Goblin Tunnels", 6), (STEAM_NAME, 14)]);
            games.migrate(&seen);
            assert_eq!(games.by_app[&SHORTCUT], Some(14));
            let mut games = by_name(&[("Goblin Tunnels", 6), (STEAM_NAME, 14), (&appid_name, 3)]);
            games.migrate(&seen);
            assert_eq!(games.by_app[&SHORTCUT], Some(3));
        }
    }

    #[test]
    fn migrating_again_changes_nothing() {
        let mut games = by_name(&[("Palworld", 9)]);
        let seen = [("Palworld", 1_623_730)];
        games.migrate(&seen);
        games.set("Palworld".into(), Some(1_623_730), Some(2));
        assert!(!games.migrate(&seen));
        assert_eq!(games.remembered("Palworld", Some(1_623_730)), Some(2));
    }

    #[test]
    fn a_name_no_recording_has_yet_applies_once_one_is_seen() {
        let mut games = by_name(&[("Bodycam", 13)]);
        assert!(!games.migrate(&[]));
        assert_eq!(games.remembered("Bodycam", Some(2_406_770)), Some(13));
        assert!(games.migrate(&[("Bodycam", 2_406_770)]));
        assert_eq!(games.remembered("Anything", Some(2_406_770)), Some(13));
    }

    #[test]
    fn a_forgotten_game_stays_forgotten() {
        let mut games = by_name(&[(STEAM_NAME, 14)]);
        games.set("Goblin Tunnels".into(), Some(SHORTCUT), None);
        assert!(!games.migrate(&[(STEAM_NAME, SHORTCUT)]));
        assert_eq!(games.remembered(STEAM_NAME, Some(SHORTCUT)), None);
    }

    #[test]
    fn without_a_recording_the_name_keeps_it() {
        let mut games = Games::default();
        games.set("Palworld".into(), None, Some(9));
        assert_eq!(games.remembered("Palworld", None), Some(9));
        games.set("Palworld".into(), None, None);
        assert_eq!(games, Games::default());
    }
}
