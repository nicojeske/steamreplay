//! Nightcap's root and what its Recordings carry beside Steam's own files. Nightcap writes Steam's
//! layout, so the readers next to this one do the rest; its `docs/format.md` is the contract.

use std::path::{Path, PathBuf};

use serde_json::Value;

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

/// What SteamReplay uses of a Recording's `nightcap.json`.
#[derive(Debug, Default, PartialEq)]
pub struct Info {
    /// The Game's name, also a shortcut's.
    pub game: Option<String>,
    /// Whether the file has the format version we know.
    pub known_format: bool,
}

/// Reads `nightcap.json` in the Recording folder `dir`. One that is missing or can't be read says nothing.
pub fn read_info(dir: &Path) -> Info {
    let path = dir.join("nightcap.json");
    let json: Value = match std::fs::read(&path)
        .map_err(|e| e.to_string())
        .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()))
    {
        Ok(json) => json,
        Err(e) => {
            log::warn!("cannot read {}: {e}", path.display());
            return Info::default();
        }
    };
    let game = json["game"].as_str().filter(|name| !name.trim().is_empty()).map(str::to_owned);
    Info { game, known_format: json["format"].as_u64() == Some(FORMAT) }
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
        let dir = tempfile::tempdir().unwrap();
        let read = |text: &str| {
            fs::write(dir.path().join("nightcap.json"), text).unwrap();
            read_info(dir.path())
        };
        let of = |game: Option<&str>, known_format| Info { game: game.map(Into::into), known_format };
        assert_eq!(read_info(dir.path()), Info::default());
        assert_eq!(read(r#"{"format": 1, "game": "Shortcut", "new": []}"#), of(Some("Shortcut"), true));
        assert_eq!(read(r#"{"format": 2, "game": "Shortcut"}"#), of(Some("Shortcut"), false));
        assert_eq!(read(r#"{"format": 1, "game": " "}"#), of(None, true));
        assert_eq!(read("{ half"), Info::default());
        assert_eq!(read("[]"), Info::default());
    }
}
