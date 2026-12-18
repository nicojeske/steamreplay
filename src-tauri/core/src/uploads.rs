//! Every clip SteamReplay uploaded to Fireshare, across all recordings: highlights with a share
//! link (kept, or un-approved after the upload) from the highlights files, and exported clips
//! with a share link from the export logs.

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::{exports, highlights};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UploadKind {
    Highlight,
    Export,
}

/// One uploaded clip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UploadedClip {
    pub kind: UploadKind,
    /// The recording id the clip was cut from.
    pub recording: String,
    /// The highlight's title, or the export's name (its file name when it has none).
    pub title: String,
    /// The local clip file; `None` for a highlight that was un-approved (its clip is deleted).
    pub clip_path: Option<PathBuf>,
    /// Whether `clip_path` is a file on disk now.
    pub exists: bool,
    /// The share link as stored: `<server>/w/<video id>`.
    pub url: String,
}

/// The stems of the files named `*<suffix>` in `<data dir>/<folder>`, sorted; none when the folder is missing.
fn stems(data_dir: &Path, folder: &str, suffix: &str) -> AppResult<Vec<String>> {
    let dir = data_dir.join(folder);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(AppError::io(dir.display(), e)),
    };
    let mut out: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().to_str()?.strip_suffix(suffix).map(str::to_owned))
        .collect();
    out.sort();
    Ok(out)
}

/// `115461900__bg__bg_1445790_…` → `115461900/bg/bg_1445790_…`: the inverse of [`file_stem`](crate::steam::recordings::file_stem)
/// for the recording ids Steam makes (their folder names have no double underscore).
fn recording_of_stem(stem: &str) -> String {
    stem.replace("__", "/")
}

/// Every uploaded clip: per recording (in id order) its highlights in time order, then its exports in time
/// order. A highlights file or export log that can't be read is skipped with a warning, so one bad file
/// doesn't hide the other recordings' uploads; it is never touched.
pub fn list(data_dir: &Path) -> AppResult<Vec<UploadedClip>> {
    let mut recordings: Vec<String> = stems(data_dir, "highlights", ".highlights.json")?
        .into_iter()
        .chain(stems(data_dir, "exports", ".exports.json")?)
        .map(|s| recording_of_stem(&s))
        .collect();
    recordings.sort();
    recordings.dedup();

    let mut out = Vec::new();
    for id in recordings {
        match highlights::load(data_dir, &id) {
            Ok(file) => {
                for r in file.records_by_time() {
                    let Some(url) = r.fireshare_url else { continue };
                    let clip_path = r.clip.map(|c| data_dir.join("highlights").join(c));
                    let exists = clip_path.as_deref().is_some_and(Path::is_file);
                    out.push(UploadedClip {
                        kind: UploadKind::Highlight,
                        recording: id.clone(),
                        title: r.title,
                        clip_path,
                        exists,
                        url,
                    });
                }
            }
            Err(e) => log::warn!("skipping the highlights of {id}: {e}"),
        }
        match exports::list(data_dir, &id) {
            Ok(clips) => {
                for c in clips {
                    let Some(url) = c.fireshare_url else { continue };
                    let title = c.name.unwrap_or_else(|| {
                        c.path.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned())
                    });
                    let exists = c.path.is_file();
                    out.push(UploadedClip {
                        kind: UploadKind::Export,
                        recording: id.clone(),
                        title,
                        clip_path: Some(c.path),
                        exists,
                        url,
                    });
                }
            }
            Err(e) => log::warn!("skipping the exports of {id}: {e}"),
        }
    }
    Ok(out)
}
