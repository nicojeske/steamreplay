//! The Clip ledger: the one place that records exported Clips and their share links.
//!
//! An export log is one versioned JSON file per Recording at `<data dir>/exports/<file stem>.exports.json`
//! with every Clip the user exported from it. The logs are the ledger's only store. Recent exports and
//! the list of uploaded Clips are read from them; the share link of a Highlight stays on its Highlight
//! record (ADR 0002), which the uploaded list reads too.
//!
//! Like the highlights file, a log that fails to parse or has a newer `version` than [`VERSION`] is an
//! [`AppError::Parse`] and is never overwritten. Writes are read-modify-write under a lock, through a
//! `.tmp` file and a rename. Stored ranges count from the Recording's start; `offset_s` is between them
//! and video time (see [`crate::stored_ranges`]). A log has no size limit and never drops a Clip. Reads across all logs (Recent, the uploaded
//! list, finding a Clip by its file) skip a log they can't read with a warning, so one bad file doesn't
//! hide the other Recordings' Clips.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::highlights::{self, Segment, file_error, moved_segments, read, write_atomic};
use crate::steam::recordings::file_stem;
use crate::stored_ranges::{self, moved};

/// The newest file format version this build reads, and the one it writes. Version 1 has ranges in video
/// time, version 2 counts them from the Recording's start.
pub const VERSION: u32 = 2;
/// The version of a log whose times are still video time, until [`migrate`] can convert it.
const VIDEO_TIME_VERSION: u32 = 1;

/// How many Clips Recent exports shows.
pub const RECENT_LIMIT: usize = 20;

/// How an export cut its clip. Every export now re-encodes ([`ExportModeKind::Precise`]); `Fast`
/// (stream copy on chunk boundaries) is what older entries and the settings key `exportMode` hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportModeKind {
    Fast,
    Precise,
}

/// The named options an export ran with; `Custom` is the user's own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportPreset {
    Discord,
    DiscordNitro,
    Original,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoCodec {
    H264,
    Hevc,
    Av1,
}

impl VideoCodec {
    pub const ALL: [VideoCodec; 3] = [Self::H264, Self::Hevc, Self::Av1];

    /// The start of ffmpeg's hardware encoder names: `h264` of `h264_nvenc`.
    pub fn prefix(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::Hevc => "hevc",
            Self::Av1 => "av1",
        }
    }

    /// ffmpeg's software encoder.
    pub fn software(self) -> &'static str {
        match self {
            Self::H264 => "libx264",
            Self::Hevc => "libx265",
            Self::Av1 => "libsvtav1",
        }
    }
}

/// Size or quality target of a precise export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Quality {
    /// Constant quality; lower is better. Mapped to each encoder's own scale.
    Crf { q: u8 },
    /// Average bitrate chosen so the file stays below `mb` megabytes.
    MaxSizeMb { mb: u32 },
}

/// What an export encodes to.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EncodeOpts {
    pub codec: VideoCodec,
    /// 1080, 720, …; keeps the aspect ratio, never upscales. `None`: source height.
    pub max_height: Option<u32>,
    /// `None`: source frame rate.
    pub fps: Option<u32>,
    /// Centre crop to 16:9 for sources wider than that.
    pub crop_16x9: bool,
    pub target: Quality,
}

/// What a Clip has for its sound.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LoggedSound {
    /// The Mix alone. What an entry that doesn't say has.
    #[default]
    Mix,
    /// The Mix and the four Tracks.
    Tracks,
    /// The Mix alone because a Track of the Recording couldn't be read. A new export would do no better, so
    /// this Clip counts as the same.
    TracksUnreadable,
}

/// One Clip exported from a Recording.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportedClip {
    pub path: PathBuf,
    /// The name the user gave the clip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The Steam game the Recording is of; empty for a Clip logged before the ledger kept it.
    #[serde(default)]
    pub game_name: String,
    /// The range the clip covers, in seconds of video time.
    #[specta(type = specta_typescript::Number)]
    pub in_s: f64,
    #[specta(type = specta_typescript::Number)]
    pub out_s: f64,
    /// The segments of that range the clip plays, joined in time order; one for a clip of the whole
    /// range. A Clip logged before the ledger kept them is read as having that one.
    #[serde(default)]
    pub segments: Vec<Segment>,
    pub mode: ExportModeKind,
    /// `None` for a Clip logged before the ledger kept it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<ExportPreset>,
    /// What it was encoded with, to tell an export of the same Clip again. `None` for a Clip logged
    /// before the ledger kept it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opts: Option<EncodeOpts>,
    /// What it has for its sound. Not named `tracks`: older entries have Track volumes under that.
    #[serde(default)]
    pub sound: LoggedSound,
    #[specta(type = specta_typescript::Number)]
    pub size_bytes: u64,
    /// RFC 3339 local time.
    pub finished_at: String,
    /// The share link once the clip was uploaded to Fireshare.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fireshare_url: Option<String>,
    /// The title given on upload, kept beside `name`: an export is compared with the clips by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload_title: Option<String>,
    /// Hidden from Recent exports. The Clip stays in its Recording's log and on the Exports track.
    #[serde(default)]
    pub removed_from_recent: bool,
}

impl ExportedClip {
    /// The same Clip where times are `by_s` larger.
    fn moved(self, by_s: f64) -> Self {
        Self {
            in_s: moved(self.in_s, by_s),
            out_s: moved(self.out_s, by_s),
            segments: moved_segments(&self.segments, by_s),
            ..self
        }
    }
}

/// A logged Clip and whether its file is there: an entry of Recent exports, and what a new export
/// is compared with.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntry {
    /// The recording id the clip was exported from.
    pub recording: String,
    pub entry: ExportedClip,
    /// The file is still there (false also when its drive is not connected).
    pub exists: bool,
}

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
    /// The highlight's title, or the export's upload title, else its name, else its file name.
    pub title: String,
    /// The local clip file; `None` for a highlight that was un-approved (its clip is deleted).
    pub clip_path: Option<PathBuf>,
    /// Whether `clip_path` is a file on disk now.
    pub exists: bool,
    /// The share link as stored: `<server>/w/<video id>`.
    pub url: String,
}

/// A log as stored, its times too.
#[derive(Debug, Serialize, Deserialize)]
struct ExportsFile {
    version: u32,
    clips: Vec<ExportedClip>,
}

impl ExportsFile {
    fn new(version: u32) -> Self {
        Self { version, clips: Vec::new() }
    }

    /// What is added to a video time with `offset_s` to store it here.
    fn shift(&self, offset_s: f64) -> f64 {
        if self.version > VIDEO_TIME_VERSION { offset_s } else { 0.0 }
    }

    /// The Clips in video time with `offset_s`.
    fn clips(self, offset_s: f64) -> Vec<ExportedClip> {
        let shift_s = self.shift(offset_s);
        self.clips.into_iter().map(|c| c.moved(-shift_s)).collect()
    }
}

/// Where the export log of Recording `id` lives.
pub fn log_path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("exports").join(format!("{}.exports.json", file_stem(id)))
}

/// What an export log is called in a sentence.
const FILE: &str = "The list of exported clips";

fn parse_error(path: &Path, e: impl std::fmt::Display) -> AppError {
    AppError::Parse(file_error(path, &format!("{FILE} can't be read"), e))
}

/// The log at `path`; `None` without one.
fn load(path: &Path) -> AppResult<Option<ExportsFile>> {
    let Some(data) = read(path, FILE)? else { return Ok(None) };
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|e| parse_error(path, e))?;
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64)
        && version > u64::from(VERSION)
    {
        return Err(AppError::Parse(file_error(
            path,
            &format!("{FILE} is from a newer version of SteamReplay"),
            format!("file version {version} is newer than this build knows ({VERSION})"),
        )));
    }
    let mut file: ExportsFile = serde_json::from_value(value).map_err(|e| parse_error(path, e))?;
    for clip in file.clips.iter_mut().filter(|c| c.segments.is_empty()) {
        clip.segments = vec![Segment { start_s: clip.in_s, end_s: clip.out_s }];
    }
    Ok(Some(file))
}

/// Converts the log of Recording `id`, whose video time has `offset_s` now, if its times are still video
/// time (see [`crate::stored_ranges`]). Whether it was converted; no log, or one that counts from the
/// Recording's start already, is left alone, and so is a broken or newer one, which is an error.
pub(crate) fn migrate(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<bool> {
    let path = log_path(data_dir, id);
    let is_old = |file: &ExportsFile| file.version <= VIDEO_TIME_VERSION;
    if load(&path)?.is_none_or(|file| !is_old(&file)) {
        return Ok(false);
    }
    let _lock = stored_ranges::lock(data_dir);
    // Read again: another process may have converted it, or added to it, while this one waited.
    let Some(file) = load(&path)?.filter(is_old) else { return Ok(false) };
    let clips = file.clips.into_iter().map(|c| c.moved(offset_s)).collect();
    save(&path, &ExportsFile { version: VERSION, clips })?;
    Ok(true)
}

fn save(path: &Path, file: &ExportsFile) -> AppResult<()> {
    let text = serde_json::to_string_pretty(file).map_err(|e| AppError::Parse(e.to_string().into()))?;
    write_atomic(path, FILE, &(text + "\n"))
}

/// Reads the log of `id` (a missing one is `new`), applies `update` to it and writes it back when `update` returned `true`.
/// A broken or newer log is an error and stays as it is. The times are the stored ones.
fn modify(data_dir: &Path, id: &str, new: ExportsFile, update: impl FnOnce(&mut ExportsFile) -> bool) -> AppResult<()> {
    let _lock = stored_ranges::lock(data_dir);
    let path = log_path(data_dir, id);
    let mut file = load(&path)?.unwrap_or(new);
    if update(&mut file) { save(&path, &file) } else { Ok(()) }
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

/// `115461900__bg__bg_1445790_…` → `115461900/bg/bg_1445790_…`: the inverse of [`file_stem`]
/// for the recording ids Steam makes (their folder names have no double underscore).
fn recording_of_stem(stem: &str) -> String {
    stem.replace("__", "/")
}

/// The ids of the Recordings that have an export log, sorted.
fn logged_recordings(data_dir: &Path) -> AppResult<Vec<String>> {
    Ok(stems(data_dir, "exports", ".exports.json")?.iter().map(|s| recording_of_stem(s)).collect())
}

/// The clips of every log that can be read, as stored, with the Recording each is from; a log that can't be read
/// is skipped with a warning.
fn all_logged(data_dir: &Path) -> AppResult<Vec<(String, Vec<ExportedClip>)>> {
    let mut out = Vec::new();
    for id in logged_recordings(data_dir)? {
        match load(&log_path(data_dir, &id)) {
            Ok(file) => out.push((id, file.map_or_else(Vec::new, |f| f.clips))),
            Err(e) => log::warn!("skipping the exports of {id}: {}", e.full()),
        }
    }
    Ok(out)
}

/// Applies `update` to the clips of every readable log and writes back those it changed.
fn modify_all(data_dir: &Path, update: impl Fn(&mut Vec<ExportedClip>) -> bool) -> AppResult<()> {
    for id in logged_recordings(data_dir)? {
        if let Err(e) = modify(data_dir, &id, ExportsFile::new(VERSION), |file| update(&mut file.clips)) {
            log::warn!("left the exports of {id} as they are: {}", e.full());
        }
    }
    Ok(())
}

// --- Recording and reading Clips -----------------------------------------------------------------

/// The Clips exported from Recording `id` in time order (by their in point, stable for equal ones);
/// empty when there is no log yet. A log that can't be read, or is from a newer version, is an error.
pub fn clips_of(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<Vec<ExportedClip>> {
    let mut clips = load(&log_path(data_dir, id))?.map_or_else(Vec::new, |f| f.clips(offset_s));
    clips.sort_by(|a, b| a.in_s.total_cmp(&b.in_s));
    Ok(clips)
}

/// The Clips of [`clips_of`], hidden ones too, each with whether its file still exists.
pub fn clips_with_files(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<Vec<RecentEntry>> {
    Ok(clips_of(data_dir, id, offset_s)?.into_iter().map(|c| with_file(id.to_owned(), c)).collect())
}

fn with_file(recording: String, entry: ExportedClip) -> RecentEntry {
    RecentEntry { recording, exists: entry.path.is_file(), entry }
}

/// Adds `clip`, exported from Recording `id`, to its log. Read-modify-write, last writer wins. A broken
/// or newer log is an error and stays as it is.
pub fn record(data_dir: &Path, id: &str, offset_s: f64, clip: &ExportedClip) -> AppResult<()> {
    modify(data_dir, id, ExportsFile::new(VERSION), |file| {
        file.clips.push(clip.clone().moved(file.shift(offset_s)));
        true
    })
}

/// Sets the Fireshare link of the Clip at `clip_path` and, unless blank, the `title` given on the upload. With `recording`, only that Recording's log is
/// looked at (a broken or newer one is an error); without, the ledger finds the Clip in its own logs,
/// skipping any it can't read. A path no log knows changes nothing.
pub fn attach_link(
    data_dir: &Path,
    clip_path: &Path,
    recording: Option<&str>,
    url: &str,
    title: Option<&str>,
) -> AppResult<()> {
    let title = title.map(str::trim).filter(|t| !t.is_empty());
    let set = |clips: &mut Vec<ExportedClip>| {
        let mut found = false;
        for clip in clips.iter_mut().filter(|c| c.path == clip_path) {
            clip.fireshare_url = Some(url.to_owned());
            if let Some(title) = title {
                clip.upload_title = Some(title.to_owned());
            }
            found = true;
        }
        found
    };
    match recording {
        Some(id) => modify(data_dir, id, ExportsFile::new(VERSION), |file| set(&mut file.clips)),
        None => modify_all(data_dir, set),
    }
}

/// Where a logged Clip starts.
#[derive(Debug, Clone, PartialEq)]
pub struct ClipStart {
    pub recording: String,
    /// Where its first segment starts, counted from the Recording's start.
    pub start_s: f64,
}

/// Where the Clip at `clip_path` starts, by its newest entry: in the log of `recording` when it is known,
/// else in any. `None` when no log that can be read has it, or when that log is still in video time.
pub fn start_of(data_dir: &Path, clip_path: &Path, recording: Option<&str>) -> Option<ClipStart> {
    let warn = |what: &str, e: AppError| log::warn!("not looking for a clip's start in {what}: {}", e.full());
    let ids = match recording {
        Some(id) => vec![id.to_owned()],
        None => logged_recordings(data_dir).unwrap_or_else(|e| {
            warn("the export logs", e);
            Vec::new()
        }),
    };
    let mut newest = None;
    for id in ids {
        let file = match load(&log_path(data_dir, &id)) {
            Ok(Some(file)) => file,
            Ok(None) => continue,
            Err(e) => {
                warn(&format!("the exports of {id}"), e);
                continue;
            }
        };
        for clip in file.clips.iter().filter(|c| c.path == clip_path) {
            let finished = finished(clip);
            if newest.as_ref().is_none_or(|(at, _)| finished >= *at) {
                let start_s = clip.segments.first().map_or(clip.in_s, |s| s.start_s);
                let start = (file.version > VIDEO_TIME_VERSION).then(|| ClipStart { recording: id.clone(), start_s });
                newest = Some((finished, start));
            }
        }
    }
    newest?.1
}

// --- Recent exports ------------------------------------------------------------------------------

/// When the Clip was finished; `None`, the oldest, for a time that can't be read.
fn finished(clip: &ExportedClip) -> Option<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(&clip.finished_at).ok()
}

/// The newest [`RECENT_LIMIT`] Clips across all logs, newest first, each with whether its file still
/// exists. Their times are the stored ones, from their Recording's start (video time in a log that
/// [`migrate`] hasn't converted yet). A Clip removed from Recent is left out of those, not replaced by an older one; a file exported to again shows its newest Clip once.
pub fn recent(data_dir: &Path) -> AppResult<Vec<RecentEntry>> {
    let mut clips: Vec<(String, ExportedClip)> = all_logged(data_dir)?
        .into_iter()
        .flat_map(|(id, clips)| clips.into_iter().map(move |c| (id.clone(), c)))
        .collect();
    // Unreadable times count as the oldest; the sort is stable, so equal times keep their log order.
    clips.sort_by_key(|(_, c)| Reverse(finished(c)));
    let mut seen = std::collections::HashSet::new();
    clips.retain(|(_, c)| seen.insert(c.path.clone()));
    // The newest Clips first, then those removed from Recent: removing one shrinks the list.
    clips.truncate(RECENT_LIMIT);
    clips.retain(|(_, c)| !c.removed_from_recent);
    Ok(clips.into_iter().map(|(recording, entry)| with_file(recording, entry)).collect())
}

/// [`recent`] in video time, as the app reads all ranges: `starts` are the `offset_s` of each Recording's
/// video time, 0 (the stored times) for one that isn't in it.
pub fn recent_at(data_dir: &Path, starts: &HashMap<String, f64>) -> AppResult<Vec<RecentEntry>> {
    let at = |r: RecentEntry| {
        let by_s = starts.get(&r.recording).copied().unwrap_or_default();
        RecentEntry { entry: r.entry.moved(-by_s), ..r }
    };
    Ok(recent(data_dir)?.into_iter().map(at).collect())
}

/// Hides the Clips at `clip_path` from Recent exports. They stay in their Recording's log.
pub fn remove_from_recent(data_dir: &Path, clip_path: &Path) -> AppResult<()> {
    modify_all(data_dir, |clips| {
        let mut changed = false;
        for clip in clips.iter_mut().filter(|c| c.path == clip_path && !c.removed_from_recent) {
            clip.removed_from_recent = true;
            changed = true;
        }
        changed
    })
}

// --- Uploaded Clips ------------------------------------------------------------------------------

/// Every Clip SteamReplay uploaded to Fireshare, across all recordings: per recording (in id order) its
/// highlights with a share link in time order (kept, or un-approved after the upload; links from the
/// highlights files), then its exported Clips with a link in time order (from the export logs). A file
/// that can't be read is skipped with a warning and never touched.
pub fn uploaded(data_dir: &Path) -> AppResult<Vec<UploadedClip>> {
    let mut recordings: Vec<String> = stems(data_dir, "highlights", ".highlights.json")?
        .iter()
        .map(|s| recording_of_stem(s))
        .chain(logged_recordings(data_dir)?)
        .collect();
    recordings.sort();
    recordings.dedup();

    let mut out = Vec::new();
    for id in recordings {
        match highlights::load(data_dir, &id, 0.0) {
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
            Err(e) => log::warn!("skipping the highlights of {id}: {}", e.full()),
        }
        match clips_of(data_dir, &id, 0.0) {
            Ok(clips) => {
                for c in clips {
                    let Some(url) = c.fireshare_url else { continue };
                    let title = c.upload_title.or(c.name).unwrap_or_else(|| {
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
            Err(e) => log::warn!("skipping the exports of {id}: {}", e.full()),
        }
    }
    Ok(out)
}

/// Whether `clip_path` is the file of an uploaded Clip that exists on disk now.
pub fn is_uploaded_on_disk(data_dir: &Path, clip_path: &Path) -> AppResult<bool> {
    Ok(uploaded(data_dir)?.iter().any(|u| u.exists && u.clip_path.as_deref() == Some(clip_path)))
}

// --- The one-time import of the settings list `recentExports` --------------------------------------

/// An entry of the settings list `recentExports` that earlier versions kept next to the export logs.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRecent {
    path: PathBuf,
    #[serde(default)]
    game_name: String,
    in_s: f64,
    out_s: f64,
    mode: ExportModeKind,
    size_bytes: u64,
    finished_at: String,
    #[serde(default)]
    fireshare_url: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    recording: Option<String>,
}

/// Imports the settings list `recentExports` (`legacy`, as stored) into the export logs. An entry whose
/// Clip is missing from its Recording's log is added; one already in the log passes its game name and
/// share link on to the log entry where that has none. Entries without a Recording (made before the export
/// log existed) and entries that don't parse are dropped. Safe to run again.
///
/// Every log is tried even after one fails. A log that is broken or from a newer version is never
/// overwritten and makes this return its error, so the caller keeps the settings list and tries again.
pub fn import_recent_exports(data_dir: &Path, legacy: &serde_json::Value) -> AppResult<()> {
    let Some(list) = legacy.as_array() else { return Ok(()) };
    let mut by_recording: std::collections::BTreeMap<String, Vec<LegacyRecent>> = std::collections::BTreeMap::new();
    for value in list {
        match serde_json::from_value::<LegacyRecent>(value.clone()) {
            Ok(entry) => match entry.recording.clone() {
                Some(recording) => by_recording.entry(recording).or_default().push(entry),
                None => log::info!("dropping the recent export {} from before the export log", entry.path.display()),
            },
            Err(e) => log::warn!("dropping a recent export that doesn't parse: {e}"),
        }
    }
    let mut first_error = None;
    for (id, entries) in by_recording {
        // The settings list has video times. A log made of it says so, and is converted once its Recording is seen.
        let result = modify(data_dir, &id, ExportsFile::new(VIDEO_TIME_VERSION), |ExportsFile { clips, .. }| {
            let mut changed = false;
            for entry in entries {
                if let Some(logged) = clips.iter_mut().find(|c| c.path == entry.path) {
                    if logged.game_name.is_empty() && !entry.game_name.is_empty() {
                        logged.game_name = entry.game_name;
                        changed = true;
                    }
                    if logged.fireshare_url.is_none() && entry.fireshare_url.is_some() {
                        logged.fireshare_url = entry.fireshare_url;
                        changed = true;
                    }
                } else {
                    clips.push(ExportedClip {
                        preset: None,
                        opts: None,
                        sound: LoggedSound::Mix,
                        path: entry.path,
                        name: entry.name,
                        game_name: entry.game_name,
                        in_s: entry.in_s,
                        out_s: entry.out_s,
                        segments: vec![Segment { start_s: entry.in_s, end_s: entry.out_s }],
                        mode: entry.mode,
                        size_bytes: entry.size_bytes,
                        finished_at: entry.finished_at,
                        fireshare_url: entry.fireshare_url,
                        upload_title: None,
                        removed_from_recent: false,
                    });
                    changed = true;
                }
            }
            changed
        });
        if let Err(e) = result {
            log::warn!("could not import the recent exports of {id}: {}", e.full());
            first_error.get_or_insert(e);
        }
    }
    first_error.map_or(Ok(()), Err)
}
