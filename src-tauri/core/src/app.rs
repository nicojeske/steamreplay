//! The app's own folders, its settings file and its bundled models, found the same way with or
//! without Tauri so the app and the CLI can't drift apart.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult, Message};

/// The Tauri bundle identifier (`tauri.conf.json`). Names the data and cache folders.
pub const IDENTIFIER: &str = "de.steamreplay.app";

/// The data folder, as Tauri's `app_data_dir`: the OS data folder + [`IDENTIFIER`].
/// `~/.local/share/de.steamreplay.app`, `%APPDATA%\de.steamreplay.app`.
pub fn data_dir() -> AppResult<PathBuf> {
    Ok(dirs::data_dir().ok_or_else(|| AppError::Io("no data folder".into()))?.join(IDENTIFIER))
}

/// The cache root: Tauri's `app_cache_dir` (the OS cache folder + [`IDENTIFIER`]) + `steamreplay`.
/// `~/.cache/de.steamreplay.app/steamreplay`, `%LOCALAPPDATA%\de.steamreplay.app\steamreplay`.
pub fn cache_root() -> AppResult<PathBuf> {
    let dir = dirs::cache_dir().ok_or_else(|| AppError::Io("no cache folder".into()))?;
    Ok(dir.join(IDENTIFIER).join("steamreplay"))
}

/// Cache sub-folders under [`cache_root`], shared by the app and the CLI.
pub const WAVEFORM_CACHE_DIR: &str = "waveform";
pub const LAUGHTER_CACHE_DIR: &str = "laughter";
/// Shout and crash curves from the laughter pass (written by the CLI only, cleared with `laughter`).
pub const SOUNDS_CACHE_DIR: &str = "sounds";
pub const THUMBS_CACHE_DIR: &str = "thumbs";
pub const PREVIEW_CACHE_DIR: &str = "preview";
pub const EXPORT_CACHE_DIR: &str = "export";
/// Contact sheets made by the CLI. Not cleared by the app's "clear cache".
pub const FRAMES_CACHE_DIR: &str = "frames";
/// Not cleared by the app's "clear cache": transcripts are expensive to make.
pub const TRANSCRIPT_CACHE_DIR: &str = "transcript";
/// Speaker guesses the CLI fetched from Fireshare (see [`crate::speakers`]). Not cleared by the
/// app's "clear cache": the app's approve picker reads them.
pub const SPEAKERS_CACHE_DIR: &str = "speakers";
/// Context pages the CLI writes for Claude to read (see [`crate::context`]); rewritten on every call.
pub const CONTEXT_DIR: &str = "context";
/// Lock files the CLI holds while it makes a recording's caches (see [`cache_lock_path`]).
pub const CACHE_LOCKS_DIR: &str = "locks";

/// The lock file of recording `session_id`'s caches under `cache_root`: one per recording, so
/// different recordings never wait for each other. Only an OS lock on it counts; the file itself
/// stays on disk and means nothing.
pub fn cache_lock_path(cache_root: &Path, session_id: &str) -> PathBuf {
    cache_root.join(CACHE_LOCKS_DIR).join(format!("{}.lock", crate::media::pyramid::cache_stem(session_id)))
}

/// The settings file's name in the data folder.
pub const SETTINGS_FILE: &str = "settings.json";
/// Settings key: use this recordings folder instead of Steam's.
pub const RECORDINGS_ROOT_OVERRIDE_KEY: &str = "recordingsRootOverride";
/// Settings key: the folder with ffmpeg and ffprobe chosen in the app's settings.
pub const FFMPEG_DIR_KEY: &str = "ffmpegDir";
/// Settings key: the only folder to look for the ASR models in (an `asr-models/` layout), instead
/// of the usual places. For tests and odd installs; the app never writes it.
pub const ASR_MODELS_DIR_KEY: &str = "asrModelsDir";

/// Settings key: the Fireshare server's URL, written by the app's Fireshare settings.
pub const FIRESHARE_URL_KEY: &str = "fireshareUrl";
/// Settings key: the Fireshare API token, written by the app's Fireshare settings.
pub const FIRESHARE_TOKEN_KEY: &str = "fireshareToken";

/// Settings key: the Person on Fireshare who records on this PC, a [`You`].
pub const YOU_ARE_KEY: &str = "youAre";

/// Settings key: the only folder to look for the bundled models (`mn10_as.onnx`) in, instead of
/// the usual places. For tests and odd installs; the app never writes it.
pub const MODELS_DIR_KEY: &str = "modelsDir";

/// The settings file the app writes through `tauri-plugin-store`.
pub fn settings_file(data_dir: &Path) -> PathBuf {
    data_dir.join(SETTINGS_FILE)
}

/// The app's settings that matter outside the app. Read-only: only the app writes the file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    /// `recordingsRootOverride`: use this recordings folder instead of Steam's.
    pub recordings_root_override: Option<PathBuf>,
    /// `ffmpegDir`: the folder with ffmpeg and ffprobe chosen in the app's settings.
    pub ffmpeg_dir: Option<PathBuf>,
    /// `asrModelsDir`: look for the ASR models only here, see [`ASR_MODELS_DIR_KEY`].
    pub asr_models_dir: Option<PathBuf>,
    /// `modelsDir`: look for the bundled models only here, see [`MODELS_DIR_KEY`].
    pub models_dir: Option<PathBuf>,
    /// `fireshareUrl`: the Fireshare server the app is connected to.
    pub fireshare_url: Option<String>,
    /// `fireshareToken`: its API token. Never printed.
    pub fireshare_token: Option<Secret>,
    /// `youAre`: who the lines of the Mic Track are from.
    pub you_are: Option<You>,
}

/// The Person on Fireshare who records on this PC, as chosen in "You are". Their name labels the lines of
/// the Mic Track, also while Fireshare isn't connected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct You {
    pub person_id: u32,
    /// The Person's name when Fireshare last listed them.
    pub name: String,
    /// The Fireshare server the Person is on.
    pub server: String,
}

/// A value that must not show up in logs or output: its `Debug` prints `***`.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("***")
    }
}

impl Settings {
    /// Reads `settings.json` in `data_dir` (a flat JSON object). A missing file or key means the
    /// default, an empty string counts as unset. A file that isn't a JSON object is an error.
    pub fn read(data_dir: &Path) -> AppResult<Self> {
        let path = settings_file(data_dir);
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(AppError::io(path.display(), e)),
        };
        let map: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&text).map_err(|e| {
            AppError::Parse(Message::new("The settings file is damaged", format!("{}: {e}", path.display())))
        })?;
        let text_of = |key: &str| map.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty());
        let path_of = |key: &str| text_of(key).map(PathBuf::from);
        Ok(Self {
            recordings_root_override: path_of(RECORDINGS_ROOT_OVERRIDE_KEY),
            ffmpeg_dir: path_of(FFMPEG_DIR_KEY),
            asr_models_dir: path_of(ASR_MODELS_DIR_KEY),
            models_dir: path_of(MODELS_DIR_KEY),
            fireshare_url: text_of(FIRESHARE_URL_KEY).map(str::to_owned),
            fireshare_token: text_of(FIRESHARE_TOKEN_KEY).map(|t| Secret(t.to_owned())),
            you_are: map.get(YOU_ARE_KEY).and_then(|v| You::deserialize(v).ok()),
        })
    }
}

/// Where the Fireshare server is and the API token to call it with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connection {
    pub url: String,
    pub token: Secret,
}

impl Settings {
    /// The Fireshare connection, when both the URL and the token are set.
    pub fn fireshare(&self) -> Option<Connection> {
        let url = self.fireshare_url.clone()?;
        let token = self.fireshare_token.clone()?;
        Some(Connection { url, token })
    }
}

/// `productName` in `tauri.conf.json`: Tauri's Linux bundles put resources in `lib/<product name>`.
pub const PRODUCT_NAME: &str = "SteamReplay";

/// The folders a bundled-file lookup tries, in order:
/// 1. `given_dir` (the app passes its Tauri resource folder);
/// 2. `<installed>/` next to the running executable (Windows install layout);
/// 3. `../lib/<product name>/<installed>` from the executable (Linux deb/AppImage layout);
/// 4. `source`, a folder of the source tree baked in at compile time (dev and `cargo install --path`).
pub(crate) fn search_dirs(installed: &str, source: &Path, given_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = given_dir.map(Path::to_path_buf).into_iter().collect();
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        dirs.push(exe_dir.join(installed));
        dirs.push(exe_dir.join("..").join("lib").join(PRODUCT_NAME).join(installed));
    }
    dirs.push(source.to_path_buf());
    dirs
}

/// The bundled model `file` (e.g. `mn10_as.onnx`). The first existing file wins, in the order of
/// [`search_dirs`] with `models/` and the source tree's `resources/models/`.
pub fn find_model(file: &str, given_dir: Option<&Path>) -> AppResult<PathBuf> {
    find_model_among(file, models_dirs(given_dir))
}

/// Like [`find_model`] without a caller folder; with `only_dir` (the `modelsDir` setting) that
/// folder is the only place looked in.
pub fn find_model_in(file: &str, only_dir: Option<&Path>) -> AppResult<PathBuf> {
    match only_dir {
        Some(dir) => find_model_among(file, vec![dir.to_path_buf()]),
        None => find_model(file, None),
    }
}

fn models_dirs(given_dir: Option<&Path>) -> Vec<PathBuf> {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("resources").join("models");
    search_dirs("models", &source, given_dir)
}

fn find_model_among(file: &str, dirs: Vec<PathBuf>) -> AppResult<PathBuf> {
    let candidates: Vec<PathBuf> = dirs.into_iter().map(|d| d.join(file)).collect();
    if let Some(found) = candidates.iter().find(|p| p.is_file()) {
        return Ok(found.clone());
    }
    let tried: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    Err(AppError::Model(format!("model {file} not found (tried: {}). Run `pnpm fetch-model`.", tried.join(", "))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_callers_model_folder_wins() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("mn10_as.onnx"), b"model").unwrap();
        assert_eq!(find_model("mn10_as.onnx", Some(dir.path())).unwrap(), dir.path().join("mn10_as.onnx"));
    }

    #[test]
    fn a_missing_model_is_a_model_error_naming_the_places_tried() {
        let dir = tempfile::tempdir().unwrap();
        let err = find_model("no-such-model.onnx", Some(dir.path())).unwrap_err();
        assert!(matches!(err, AppError::Model(_)), "{err:?}");
        let msg = err.to_string();
        assert!(msg.contains("no-such-model.onnx") && msg.contains(&dir.path().display().to_string()), "{msg}");
    }
}
