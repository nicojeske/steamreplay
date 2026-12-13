//! The export log: one versioned JSON file per recording at
//! `<data dir>/exports/<file stem>.exports.json` with every clip the user exported from it.
//!
//! Like the highlights file, a file that fails to parse or has a newer `version` than [`VERSION`]
//! is an [`AppError::Parse`] and is never overwritten. Writes are read-modify-write through a
//! `.tmp` file and a rename. The log has no size limit and never drops a clip. Highlight clips
//! are not logged here (ADR 0002): they live in the highlights file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::highlights::{read, write_atomic};
use crate::steam::recordings::file_stem;

/// The file format version this build reads and writes.
pub const VERSION: u32 = 1;

/// How an export cut its clip; also what the export panel remembers between runs (settings keys
/// `exportMode`, `exportPrecise`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportModeKind {
    Fast,
    Precise,
}

/// One clip exported from a recording.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportedClip {
    pub path: PathBuf,
    /// The name the user gave the clip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The actual (snapped) range, in seconds from the recording's start.
    #[specta(type = specta_typescript::Number)]
    pub in_s: f64,
    #[specta(type = specta_typescript::Number)]
    pub out_s: f64,
    pub mode: ExportModeKind,
    #[specta(type = specta_typescript::Number)]
    pub size_bytes: u64,
    /// RFC 3339 local time.
    pub finished_at: String,
    /// The share link once the clip was uploaded to Fireshare.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fireshare_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct ExportsFile {
    version: u32,
    clips: Vec<ExportedClip>,
}

/// Where the export log of recording `id` lives.
pub fn path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("exports").join(format!("{}.exports.json", file_stem(id)))
}

fn parse_error(path: &Path, e: impl std::fmt::Display) -> AppError {
    AppError::Parse(format!("{}: {e}", path.display()))
}

fn load(path: &Path) -> AppResult<Vec<ExportedClip>> {
    let Some(data) = read(path)? else { return Ok(Vec::new()) };
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|e| parse_error(path, e))?;
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64)
        && version > u64::from(VERSION)
    {
        return Err(parse_error(path, format!("file version {version} is newer than this build knows ({VERSION})")));
    }
    let file: ExportsFile = serde_json::from_value(value).map_err(|e| parse_error(path, e))?;
    Ok(file.clips)
}

/// The clips exported from recording `id` in time order (by their in point, stable for equal ones);
/// empty when there is no file yet. A file that can't be read, or is from a newer version, is an error.
pub fn list(data_dir: &Path, id: &str) -> AppResult<Vec<ExportedClip>> {
    let mut clips = load(&path(data_dir, id))?;
    clips.sort_by(|a, b| a.in_s.total_cmp(&b.in_s));
    Ok(clips)
}

/// Adds `clip` to the log of recording `id`. Read-modify-write, last writer wins. A broken or
/// newer file is an error and stays as it is.
pub fn record(data_dir: &Path, id: &str, clip: &ExportedClip) -> AppResult<()> {
    let path = path(data_dir, id);
    let mut clips = load(&path)?;
    clips.push(clip.clone());
    let text = serde_json::to_string_pretty(&ExportsFile { version: VERSION, clips })
        .map_err(|e| AppError::Parse(e.to_string()))?;
    write_atomic(&path, &(text + "\n"))
}

/// Sets the Fireshare link of the clip at `clip_path` in the log of recording `id`. A path the log
/// doesn't know (or no log at all) changes nothing. A broken or newer file is an error.
pub fn set_link(data_dir: &Path, id: &str, clip_path: &Path, url: &str) -> AppResult<()> {
    let path = path(data_dir, id);
    let mut clips = load(&path)?;
    let mut found = false;
    for clip in clips.iter_mut().filter(|c| c.path == clip_path) {
        clip.fireshare_url = Some(url.to_owned());
        found = true;
    }
    if !found {
        return Ok(());
    }
    let text = serde_json::to_string_pretty(&ExportsFile { version: VERSION, clips })
        .map_err(|e| AppError::Parse(e.to_string()))?;
    write_atomic(&path, &(text + "\n"))
}
