//! The Fireshare settings: server URL, API token, the Fireshare game last chosen for each Steam game
//! and the people last approved with. Commands go through here and never name a settings key. Also
//! builds the [`Client`] from them, and holds the connection the user is approving in the browser.

use std::collections::HashMap;

use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

use super::{Client, ConnectInfo, FireshareConfig, client, connect};
use crate::settings::{read, write};
use steamreplay_core::error::{AppError, AppResult};

const URL_KEY: &str = "fireshareUrl";
const TOKEN_KEY: &str = "fireshareToken";
const GAMES_KEY: &str = "fireshareGameMap";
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

/// The Fireshare game last chosen for this Steam game.
pub fn game(app: &AppHandle, steam_game: &str) -> Option<u32> {
    read::<HashMap<String, u32>>(app, GAMES_KEY).unwrap_or_default().get(steam_game).copied()
}

/// Remembers `game_id` for the Steam game; `None` forgets it.
pub fn set_game(app: &AppHandle, steam_game: String, game_id: Option<u32>) -> AppResult<()> {
    let mut map = read::<HashMap<String, u32>>(app, GAMES_KEY).unwrap_or_default();
    match game_id {
        Some(g) => map.insert(steam_game, g),
        None => map.remove(&steam_game),
    };
    write(app, GAMES_KEY, Some(map))
}

/// The Fireshare tag names of the last approval with Fireshare connected; they start ticked in the
/// next approve picker.
pub fn last_people(app: &AppHandle) -> Vec<String> {
    read::<Vec<String>>(app, LAST_PEOPLE_KEY).unwrap_or_default()
}

pub fn set_last_people(app: &AppHandle, people: Vec<String>) -> AppResult<()> {
    write(app, LAST_PEOPLE_KEY, Some(people))
}
