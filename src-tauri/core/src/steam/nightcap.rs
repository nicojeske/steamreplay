//! Nightcap's root and what its Recordings carry beside Steam's own files. Nightcap writes Steam's
//! layout, so the readers next to this one do the rest; its `docs/format.md` is the contract.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use specta::Type;

use crate::media::chunks::stream_init;
use crate::tracks::TRACK_STREAMS;

/// The account id of Nightcap's root. Steam's are numbers, and `custom` is the folder override's.
pub const ACCOUNT_ID: &str = "nightcap";

/// The version of the format contract we know: with it, streams 2 to 5 are the Game, Mic, Voice and Other Tracks.
const FORMAT: u64 = 1;

/// The file in which Nightcap says where its root is: `~/.config/nightcap/root`, `%APPDATA%\Nightcap\root`.
pub fn pointer_file() -> Option<PathBuf> {
    let name = if cfg!(windows) { "Nightcap" } else { "nightcap" };
    Some(dirs::config_dir()?.join(name).join("root"))
}

/// The root that the pointer file names, there or not. `None` without a pointer file: there is no
/// Nightcap footage on this PC.
pub fn read_pointer(file: &Path) -> Option<PathBuf> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::warn!("cannot read {}: {e}", file.display());
            return None;
        }
    };
    let line = text.strip_suffix('\n').unwrap_or(&text);
    let root = PathBuf::from(line.strip_suffix('\r').unwrap_or(line));
    if !root.is_absolute() {
        log::warn!("{} names no folder", file.display());
        return None;
    }
    Some(root)
}

/// Why a Recording of Nightcap's plays with the Mix alone, like one of Steam's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TracksNote {
    /// `nightcap.json` has a format version we don't know: a newer SteamReplay may.
    OtherFormat,
    /// `nightcap.json` is missing, can't be read or names no format.
    NoInfo,
    /// The format is ours, but not all of streams 2 to 5 are there.
    Incomplete,
}

/// What SteamReplay uses of a Recording's `nightcap.json`.
#[derive(Debug, PartialEq)]
pub struct Info {
    /// The Game's name, also a shortcut's.
    pub game: Option<String>,
    /// `None`: the Game, Mic, Voice and Other Tracks can be used.
    pub note: Option<TracksNote>,
}

/// Reads `nightcap.json` in the Recording folder `dir`. One that is missing or can't be read gives no name.
/// Of another format version, only the name is taken, if it is still a text.
pub fn read_info(dir: &Path) -> Info {
    let path = dir.join("nightcap.json");
    let json: Value = match std::fs::read(&path)
        .map_err(|e| e.to_string())
        .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()))
    {
        Ok(json) => json,
        Err(e) => {
            log::warn!("cannot read {}: {e}", path.display());
            return Info { game: None, note: Some(TracksNote::NoInfo) };
        }
    };
    let game = json["game"].as_str().filter(|name| !name.trim().is_empty()).map(str::to_owned);
    let format = &json["format"];
    let note = if format.is_null() {
        Some(TracksNote::NoInfo)
    } else if format.as_u64() != Some(FORMAT) {
        Some(TracksNote::OtherFormat)
    } else {
        let has_tracks = TRACK_STREAMS.iter().all(|&stream| dir.join(stream_init(stream)).is_file());
        (!has_tracks).then_some(TracksNote::Incomplete)
    };
    Info { game, note }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn pointer() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("root");
        assert_eq!(read_pointer(&file), None);
        let root = dir.path().join("a root ");
        for ending in ["", "\n", "\r\n"] {
            fs::write(&file, format!("{}{ending}", root.display())).unwrap();
            assert_eq!(read_pointer(&file), Some(root.clone()), "{ending:?}");
        }
        for text in ["", "\n", "relative/path\n"] {
            fs::write(&file, text).unwrap();
            assert_eq!(read_pointer(&file), None, "{text:?}");
        }
    }

    #[test]
    fn info() {
        use TracksNote::{Incomplete, NoInfo, OtherFormat};

        let dir = tempfile::tempdir().unwrap();
        let tracks = |there: bool| {
            for stream in 2..=5 {
                let init = dir.path().join(format!("init-stream{stream}.m4s"));
                if there { fs::write(init, b"i").unwrap() } else { fs::remove_file(init).unwrap() }
            }
        };
        let read = |text: &str| {
            fs::write(dir.path().join("nightcap.json"), text).unwrap();
            read_info(dir.path())
        };
        let of = |game: Option<&str>, note| Info { game: game.map(Into::into), note };
        tracks(true);
        assert_eq!(read_info(dir.path()), of(None, Some(NoInfo)), "no file");
        assert_eq!(read(r#"{"format": 1, "game": "Shortcut", "new": []}"#), of(Some("Shortcut"), None));
        assert_eq!(read(r#"{"format": 1, "game": " "}"#), of(None, None));
        for format in ["2", "0", "\"2\"", "1.5", "[1]", "{}"] {
            let text = format!(r#"{{"format": {format}, "game": "Shortcut", "streams": []}}"#);
            assert_eq!(read(&text), of(Some("Shortcut"), Some(OtherFormat)), "{format}");
        }
        assert_eq!(read(r#"{"format": 2, "game": {"name": "Shortcut"}}"#), of(None, Some(OtherFormat)));
        for text in ["", "{ half", r#"{"format": 1, "game": "Sho"#, "[]", "1"] {
            assert_eq!(read(text), of(None, Some(NoInfo)), "{text:?}");
        }
        assert_eq!(read(r#"{"game": "Shortcut"}"#), of(Some("Shortcut"), Some(NoInfo)));
        tracks(false);
        assert_eq!(read(r#"{"format": 1}"#), of(None, Some(Incomplete)));
        assert_eq!(read(r#"{"format": 2}"#), of(None, Some(OtherFormat)));
    }
}
