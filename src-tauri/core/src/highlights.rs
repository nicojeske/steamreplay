//! The highlights store: one versioned JSON file per recording at
//! `<data dir>/highlights/<file stem>.highlights.json`, shared by the app and the CLI.
//!
//! Unlike labels, a broken file is never treated as empty: a file that fails to parse or has a
//! newer `version` than [`VERSION`] is an [`AppError::Parse`], so nothing is overwritten by accident.
//! Writers (read-modify-write with a `.tmp` file and a rename) build on [`load`] and [`path`].

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::steam::recordings::file_stem;

/// The file format version this build reads and writes.
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Funny,
    Hype,
    Fail,
    Story,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Suggested,
    Kept,
    Ignored,
}

/// One suggested moment and what became of it. `id` is unique in its file and never reused or changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    /// The recording id this record belongs to.
    pub recording: String,
    /// Seconds from the recording's start.
    pub start_s: f64,
    pub end_s: f64,
    pub kind: Kind,
    pub title: String,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// 1 to 5.
    pub rank: u8,
    pub status: Status,
    /// The model that suggested it.
    pub model: String,
    pub created_at: String,
    /// The exported clip; set only on `kept`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip: Option<String>,
    #[serde(default)]
    pub people: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fireshare_url: Option<String>,
}

/// A finished gather run. A recording is gathered when it has at least one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub finished_at: String,
    pub model: String,
    /// Records added since the previous run finished.
    pub suggestions: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HighlightsFile {
    pub version: u32,
    pub records: Vec<Record>,
    pub runs: Vec<Run>,
}

impl Default for HighlightsFile {
    fn default() -> Self {
        Self { version: VERSION, records: Vec::new(), runs: Vec::new() }
    }
}

impl HighlightsFile {
    /// The records in time order (stable for equal start times).
    pub fn records_by_time(&self) -> Vec<Record> {
        let mut records = self.records.clone();
        records.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
        records
    }
}

/// Where the highlights of recording `id` live.
pub fn path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("highlights").join(format!("{}.highlights.json", file_stem(id)))
}

/// The highlights of recording `id`; empty when there is no file yet.
/// A file that can't be read as such, or is from a newer version, is an error.
pub fn load(data_dir: &Path, id: &str) -> AppResult<HighlightsFile> {
    let path = path(data_dir, id);
    let data = match std::fs::read(&path) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HighlightsFile::default()),
        Err(e) => return Err(AppError::io(path.display(), e)),
    };
    let parse_err = |e: serde_json::Error| AppError::Parse(format!("{}: {e}", path.display()));
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(parse_err)?;
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64)
        && version > u64::from(VERSION)
    {
        return Err(AppError::Parse(format!(
            "{}: file version {version} is newer than this build knows ({VERSION})",
            path.display()
        )));
    }
    serde_json::from_value(value).map_err(parse_err)
}
