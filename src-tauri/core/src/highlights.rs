//! The highlights store: one versioned JSON file per recording at
//! `<data dir>/highlights/<file stem>.highlights.json`, shared by the app and the CLI.
//!
//! Unlike labels, a broken file is never treated as empty: a file that fails to parse or has a
//! newer `version` than [`VERSION`] is an [`AppError::Parse`], so nothing is overwritten by accident.
//! Writes are read-modify-write under a lock, with a `.tmp` file and a rename, through `Stored`, which
//! keeps existing records, runs and unknown fields as their exact text.
//!
//! Stored segments count from the Recording's start, what this module takes and returns is video time;
//! `offset_s` is between the two (see [`crate::stored_ranges`]).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use specta::Type;

use crate::error::{AppError, AppResult, Message};
use crate::steam::recordings::file_stem;
use crate::stored_ranges::{self, WriteLock, moved};

/// The newest file format version this build reads, and the one it writes. Version 1 had one range per
/// record, version 2 has segments in video time, version 3 counts them from the Recording's start.
pub const VERSION: u32 = 3;
/// The version of a file whose times are still video time, until [`migrate`] can convert it.
const VIDEO_TIME_VERSION: u32 = 2;

/// Most segments a suggestion can come with. A person can cut it into more in the app.
pub const MAX_SEGMENTS: usize = 3;
/// Most seconds from the first segment's start to the last segment's end of a suggestion as it comes in.
pub const MAX_SPAN_S: f64 = 180.0;

/// The `model` of a running gag that a person started in the app.
pub const BY_PERSON: &str = "person";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Funny,
    Hype,
    Fail,
    Story,
    Other,
}

impl Kind {
    /// As it is stored, shown to Claude and sent to Fireshare.
    pub fn name(self) -> &'static str {
        match self {
            Self::Funny => "funny",
            Self::Hype => "hype",
            Self::Fail => "fail",
            Self::Story => "story",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Suggested,
    Kept,
    Ignored,
}

/// One continuous range of a recording, in seconds of video time.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    #[specta(type = specta_typescript::Number)]
    pub start_s: f64,
    #[specta(type = specta_typescript::Number)]
    pub end_s: f64,
}

impl Segment {
    /// The same footage where times are `by_s` larger.
    pub fn moved(self, by_s: f64) -> Self {
        Self { start_s: moved(self.start_s, by_s), end_s: moved(self.end_s, by_s) }
    }
}

/// `segments` where times are `by_s` larger.
pub fn moved_segments(segments: &[Segment], by_s: f64) -> Vec<Segment> {
    segments.iter().map(|s| s.moved(by_s)).collect()
}

/// One suggested moment and what became of it. `id` is unique in its file and never reused or changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HighlightRecord {
    pub id: String,
    /// The recording id this record belongs to.
    pub recording: String,
    /// At least one range, in time order and apart from each other. Claude suggests at most
    /// [`MAX_SEGMENTS`]; a person can cut a suggestion into more before approving it.
    pub segments: Vec<Segment>,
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

impl HighlightRecord {
    /// Where the first segment starts.
    pub fn start_s(&self) -> f64 {
        self.segments.first().map_or(0.0, |s| s.start_s)
    }

    /// Where the last segment ends.
    pub fn end_s(&self) -> f64 {
        self.segments.last().map_or(0.0, |s| s.end_s)
    }
}

/// A running gag: records of one recording about one recurring joke, at least two when a gather run
/// finds it and one when a person starts it. It has no status of its own; its members keep theirs.
/// `id` (`g<number>`) is unique in its file and never reused.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Gag {
    pub id: String,
    pub title: String,
    /// Empty for one that a person started.
    pub reason: String,
    /// Ids of records of the same recording; a record is in at most one gag.
    pub members: Vec<String>,
    /// The model that found it, or [`BY_PERSON`].
    pub model: String,
    pub created_at: String,
    /// The gag video, once made: the name of the file in the `clips` folder ([`gag_video_path`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
    /// The kept members the video was made from, in time order. Compared with the kept members of
    /// now to tell a video that is out of date.
    #[serde(default, rename = "videoMembers", skip_serializing_if = "Vec::is_empty")]
    pub video_members: Vec<String>,
    /// Where the video starts, in seconds from the Recording's start: where the first of `video_members`
    /// did when it was made. `None` when that wasn't known, or by an earlier version.
    #[serde(default, rename = "videoStartS", skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Number>)]
    pub video_start_s: Option<f64>,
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
    pub records: Vec<HighlightRecord>,
    pub runs: Vec<Run>,
    /// Absent from a file that never had one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gags: Vec<Gag>,
    /// How many gags were ever made, so that ids are not reused after a delete. Written once a
    /// gag has been made.
    #[serde(default, rename = "gagsMade", skip_serializing_if = "is_zero")]
    pub gags_made: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl Default for HighlightsFile {
    fn default() -> Self {
        Self { version: VERSION, records: Vec::new(), runs: Vec::new(), gags: Vec::new(), gags_made: 0 }
    }
}

/// How many records of a file have each status.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Type)]
pub struct StatusCounts {
    pub suggested: u32,
    pub kept: u32,
    pub ignored: u32,
}

impl HighlightsFile {
    pub fn counts(&self) -> StatusCounts {
        let mut counts = StatusCounts::default();
        for record in &self.records {
            match record.status {
                Status::Suggested => counts.suggested += 1,
                Status::Kept => counts.kept += 1,
                Status::Ignored => counts.ignored += 1,
            }
        }
        counts
    }

    /// The highest number a gag of this file ever had. The next one gets the number after it, so
    /// that no id is reused after a delete.
    fn last_gag_number(&self) -> u32 {
        self.gags_made.max(self.gags.iter().filter_map(|g| gag_number(&g.id)).max().unwrap_or(0))
    }

    /// Record `id`, which is to join a gag. One that is not in the file is [`AppError::NotFound`]; one
    /// already in a gag is [`AppError::Conflict`]. An error says only the reason, as the caller knows the record.
    fn record_without_gag(&self, id: &str) -> AppResult<&HighlightRecord> {
        let record = self.records.iter().find(|r| r.id == id).ok_or_else(record_gone)?;
        match self.gags.iter().find(|g| g.members.iter().any(|m| m == id)) {
            Some(holder) => Err(AppError::Conflict(format!("It is already in “{}”", holder.title))),
            None => Ok(record),
        }
    }

    /// A recording is gathered once it has a finished run.
    pub fn is_gathered(&self) -> bool {
        !self.runs.is_empty()
    }

    /// When the latest run finished.
    pub fn last_run_at(&self) -> Option<&str> {
        self.runs.last().map(|r| r.finished_at.as_str())
    }

    /// Where `record` of this file, which was read with `offset_s`, starts, counted from the Recording's
    /// start. `None` while the file is still in video time: when that was true isn't known.
    pub fn stored_start(&self, record: &HighlightRecord, offset_s: f64) -> Option<f64> {
        (self.version > VIDEO_TIME_VERSION).then(|| moved(record.start_s(), offset_s))
    }

    /// The records in time order (stable for equal start times).
    pub fn records_by_time(&self) -> Vec<HighlightRecord> {
        let mut records = self.records.clone();
        records.sort_by(|a, b| a.start_s().total_cmp(&b.start_s()));
        records
    }
}

/// What the app shows of a recording's highlights.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// In time order.
    pub records: Vec<HighlightRecord>,
    pub counts: StatusCounts,
    pub gags: Vec<Gag>,
    /// The ids of the gags whose video is out of date: members or their clips changed since it was
    /// made, or the file is gone. See [`crate::gag_video`].
    pub stale_gag_videos: Vec<String>,
    /// Whether a gather run has finished; tells "never gathered" from "gathered, no suggestions".
    pub gathered: bool,
}

/// The records of recording `id` with its counts and gathered state. A file that can't be read
/// or is from a newer version is an error, never an empty listing.
pub fn list(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<Listing> {
    let file = load(data_dir, id, offset_s)?;
    Ok(Listing {
        records: file.records_by_time(),
        counts: file.counts(),
        gags: file.gags.clone(),
        stale_gag_videos: crate::gag_video::stale_videos(data_dir, id, &file),
        gathered: file.is_gathered(),
    })
}

/// The counts of those `ids` that have records. One whose file can't be read is left out, so it
/// never fails the others.
pub fn counts_of(data_dir: &Path, ids: &[String]) -> BTreeMap<String, StatusCounts> {
    ids.iter()
        .filter_map(|id| match load(data_dir, id, 0.0) {
            Ok(file) => (!file.records.is_empty()).then(|| (id.clone(), file.counts())),
            Err(e) => {
                log::warn!("no counts for {id}: {}", e.full());
                None
            }
        })
        .collect()
}

/// Where the highlights of recording `id` live.
pub fn path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("highlights").join(format!("{}.highlights.json", file_stem(id)))
}

/// The highlights of recording `id`; empty when there is no file yet.
/// A file that can't be read as such, or is from a newer version, is an error.
pub fn load(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<HighlightsFile> {
    let path = path(data_dir, id);
    match read(&path, FILE)? {
        Some(data) => parse(&path, &data, offset_s),
        None => Ok(HighlightsFile::default()),
    }
}

/// Converts the file of recording `id`, whose video time has `offset_s` now, if its times are still
/// video time (see [`crate::stored_ranges`]). Whether it was converted; no file, or one that counts
/// from the recording's start already, is left alone, and so is a broken or newer one, which is an error.
pub(crate) fn migrate(data_dir: &Path, id: &str, offset_s: f64) -> AppResult<bool> {
    let path = path(data_dir, id);
    let is_current = |data: &[u8]| stored_ranges::version_of(data) == Some(VERSION);
    if read(&path, FILE)?.is_none_or(|data| is_current(&data)) {
        return Ok(false);
    }
    let _lock = stored_ranges::lock(data_dir);
    // Read again: another process may have converted it, or added to it, while this one waited.
    let Some(data) = read(&path, FILE)?.filter(|data| !is_current(data)) else { return Ok(false) };
    parse(&path, &data, offset_s)?;
    let failed = |e| parse_error(&path, e);
    let mut stored = Stored::from_slice(&data).map_err(failed)?;
    for record in &mut stored.records {
        let mut fields: Fields = serde_json::from_str(record.get()).map_err(failed)?;
        fields.move_segments(offset_s).map_err(failed)?;
        *record = fields.render()?;
    }
    stored.version = VERSION;
    write_atomic(&path, FILE, &stored.render())?;
    Ok(true)
}

/// What the highlights file is called in a sentence.
const FILE: &str = "The highlights file";

/// The bytes of the file at `path`, `None` without one. `what` names it in the error's sentence.
pub(crate) fn read(path: &Path, what: &str) -> AppResult<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::Io(file_error(path, &format!("{what} can't be read"), e))),
    }
}

/// `sentence` about a file of the app's, with its path and the cause as details.
pub(crate) fn file_error(path: &Path, sentence: &str, cause: impl std::fmt::Display) -> Message {
    Message::new(sentence, format!("{}: {cause}", path.display()))
}

fn parse_error(path: &Path, e: serde_json::Error) -> AppError {
    AppError::Parse(file_error(path, &format!("{FILE} can't be read"), e))
}

/// What is added to a video time with `offset_s` to store it in a file of `version`.
fn stored_shift(version: u32, offset_s: f64) -> f64 {
    if version > VIDEO_TIME_VERSION { offset_s } else { 0.0 }
}

fn parse(path: &Path, data: &[u8], offset_s: f64) -> AppResult<HighlightsFile> {
    let mut value: serde_json::Value = serde_json::from_slice(data).map_err(|e| parse_error(path, e))?;
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64)
        && version > u64::from(VERSION)
    {
        return Err(AppError::Parse(file_error(
            path,
            &format!("{FILE} is from a newer version of SteamReplay"),
            format!("file version {version} is newer than this build knows ({VERSION})"),
        )));
    }
    // Version 1 records have one range, `startS` and `endS`; it becomes their one segment.
    if let Some(records) = value.get_mut("records").and_then(serde_json::Value::as_array_mut) {
        for record in records.iter_mut().filter_map(serde_json::Value::as_object_mut) {
            if !record.contains_key("segments")
                && let (Some(start_s), Some(end_s)) = (record.remove("startS"), record.remove("endS"))
            {
                record.insert("segments".to_owned(), serde_json::json!([{"startS": start_s, "endS": end_s}]));
            }
        }
    }
    let mut file: HighlightsFile = serde_json::from_value(value).map_err(|e| parse_error(path, e))?;
    let shift_s = stored_shift(file.version, offset_s);
    for record in &mut file.records {
        record.segments = moved_segments(&record.segments, -shift_s);
    }
    Ok(file)
}

// ---- Writing ----

/// One suggestion as Claude sends it: one to three ranges in seconds from the recording's start.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub segments: Vec<Segment>,
    pub kind: Kind,
    pub title: String,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// 1 to 5.
    pub rank: u8,
}

/// A time is seconds as a number, or a string `parse_time` reads (`"754"`, `"12:34"`, `"1:02:03"`).
/// `label` prefixes the field in messages.
fn time_field(object: &serde_json::Map<String, serde_json::Value>, field: &str, label: &str) -> Result<f64, String> {
    let not_a_time = || format!("{label}{field} must be a number or a time like 12:34");
    match object.get(field) {
        Some(serde_json::Value::String(text)) => {
            crate::context::parse_time(text).map_err(|e| format!("{label}{field}: {e}"))
        }
        Some(v) => v.as_f64().ok_or_else(not_a_time),
        None => Err(not_a_time()),
    }
}

/// One range of `object` (`startS`, `endS`) within a recording of `duration_s`; `label` prefixes
/// the field names in messages.
fn range_of(
    object: &serde_json::Map<String, serde_json::Value>,
    label: &str,
    duration_s: f64,
) -> Result<Segment, String> {
    let start_s = time_field(object, "startS", label)?;
    let end_s = time_field(object, "endS", label)?;
    if start_s < 0.0 {
        return Err(format!("{label}startS must not be negative (got {start_s})"));
    }
    if end_s <= start_s {
        return Err(format!("{label}endS must be after startS (got {start_s} to {end_s})"));
    }
    if end_s > duration_s {
        return Err(format!("{label}endS is past the end of the recording ({end_s} > {duration_s})"));
    }
    Ok(Segment { start_s, end_s })
}

/// Segments whose gap is no wider than this (1 ms) touch: a time is not known more exactly.
const TOUCH_TOLERANCE_S: f64 = 0.001;

/// Checks the limits of a new suggestion's segments: 1 to [`MAX_SEGMENTS`], in time order, neither
/// overlapping nor touching (touching ranges are one segment), the last ending at most
/// [`MAX_SPAN_S`] after the first starts. The error names the broken limit.
fn check_segments(segments: &[Segment]) -> Result<(), String> {
    if segments.is_empty() {
        return Err("segments needs at least one segment".to_owned());
    }
    if segments.len() > MAX_SEGMENTS {
        return Err(format!("segments: at most {MAX_SEGMENTS} segments are allowed (got {})", segments.len()));
    }
    for (i, pair) in segments.windows(2).enumerate() {
        let (a, b) = (pair[0], pair[1]);
        let n = i + 1;
        if b.start_s < a.start_s {
            return Err(format!("segments[{n}] is not in time order: it starts before segments[{i}]"));
        }
        if b.start_s < a.end_s - TOUCH_TOLERANCE_S {
            return Err(format!("segments[{i}] and segments[{n}] overlap"));
        }
        if b.start_s <= a.end_s + TOUCH_TOLERANCE_S {
            return Err(format!("segments[{i}] and segments[{n}] touch: touching ranges are one segment"));
        }
    }
    let span = segments[segments.len() - 1].end_s - segments[0].start_s;
    if span > MAX_SPAN_S {
        return Err(format!("segments span {span} s from the first start to the last end, at most {MAX_SPAN_S} s"));
    }
    Ok(())
}

impl Suggestion {
    /// Reads and checks one suggestion for a recording of `duration_s` seconds: its range as
    /// `startS` and `endS`, or as `segments` (a list of such ranges). The error names the
    /// offending field or limit.
    pub fn from_json(value: &serde_json::Value, duration_s: f64) -> Result<Self, String> {
        let object = value.as_object().ok_or("must be an object")?;
        let text = |field: &str| -> Result<String, String> {
            let text =
                object.get(field).and_then(serde_json::Value::as_str).ok_or_else(|| format!("{field} must be text"))?;
            if text.trim().is_empty() {
                return Err(format!("{field} must not be empty"));
            }
            Ok(text.to_owned())
        };
        let segments = match object.get("segments") {
            Some(_) if object.contains_key("startS") || object.contains_key("endS") => {
                return Err("give either startS and endS or segments, not both".to_owned());
            }
            Some(list) => {
                let list = list.as_array().ok_or("segments must be a list of {startS, endS}")?;
                let segments = list
                    .iter()
                    .enumerate()
                    .map(|(i, item)| {
                        let item = item.as_object().ok_or_else(|| format!("segments[{i}] must be an object"))?;
                        range_of(item, &format!("segments[{i}]."), duration_s)
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                check_segments(&segments)?;
                segments
            }
            None => {
                let segment = range_of(object, "", duration_s)?;
                check_segments(&[segment])?;
                vec![segment]
            }
        };
        let kind = object
            .get("kind")
            .and_then(|v| serde_json::from_value::<Kind>(v.clone()).ok())
            .ok_or("kind must be one of funny, hype, fail, story, other")?;
        let rank = match object.get("rank").and_then(serde_json::Value::as_i64) {
            Some(rank @ 1..=5) => rank as u8,
            _ => return Err("rank must be a whole number from 1 to 5".to_owned()),
        };
        let quote = match object.get("quote") {
            None | Some(serde_json::Value::Null) => None,
            Some(v) => Some(v.as_str().ok_or("quote must be text")?.to_owned()),
        };
        Ok(Self { segments, kind, title: text("title")?, reason: text("reason")?, quote, rank })
    }
}

/// Reads a JSON list of suggestions for a recording of `duration_s` seconds. One bad item
/// rejects the batch; the error names it as `suggestions[<index>]`.
pub fn parse_batch(input: &str, duration_s: f64) -> Result<Vec<Suggestion>, String> {
    let value: serde_json::Value = serde_json::from_str(input).map_err(|e| format!("not JSON: {e}"))?;
    let items = value.as_array().ok_or("expected a JSON list of suggestions")?;
    items
        .iter()
        .enumerate()
        .map(|(i, item)| Suggestion::from_json(item, duration_s).map_err(|e| format!("suggestions[{i}]: {e}")))
        .collect()
}

/// A running gag as Claude sends it with the closing call: no id yet.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GagDraft {
    pub title: String,
    pub reason: String,
    /// Record ids.
    pub members: Vec<String>,
}

impl GagDraft {
    fn from_json(value: &serde_json::Value) -> Result<Self, String> {
        let object = value.as_object().ok_or("must be an object")?;
        let text = |field: &str| -> Result<String, String> {
            let text =
                object.get(field).and_then(serde_json::Value::as_str).ok_or_else(|| format!("{field} must be text"))?;
            if text.trim().is_empty() {
                return Err(format!("{field} must not be empty"));
            }
            Ok(text.to_owned())
        };
        let members = object
            .get("members")
            .and_then(serde_json::Value::as_array)
            .ok_or("members must be a list of record ids")?
            .iter()
            .map(|m| m.as_str().map(str::to_owned).ok_or("members must be a list of record ids"))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self { title: text("title")?, reason: text("reason")?, members })
    }
}

/// What stdin of `suggest` holds: suggestions and, in the object form, running gags.
#[derive(Debug, Clone, PartialEq)]
pub struct Input {
    pub suggestions: Vec<Suggestion>,
    pub gags: Vec<GagDraft>,
}

/// Reads the input of `suggest` for a recording of `duration_s` seconds: a JSON list of
/// suggestions, or `{"suggestions": [...], "gags": [{title, reason, members}]}` (either key may
/// be left out). The error names the offending item as `suggestions[<index>]` or `gags[<index>]`.
pub fn parse_input(input: &str, duration_s: f64) -> Result<Input, String> {
    let value: serde_json::Value = serde_json::from_str(input).map_err(|e| format!("not JSON: {e}"))?;
    let Some(object) = value.as_object() else {
        return Ok(Input { suggestions: parse_batch(input, duration_s)?, gags: Vec::new() });
    };
    if let Some(unknown) = object.keys().find(|k| !matches!(k.as_str(), "suggestions" | "gags")) {
        return Err(format!(
            "unexpected field {unknown}: expected a JSON list of suggestions or {{suggestions, gags}}"
        ));
    }
    let suggestions = match object.get("suggestions") {
        None => Vec::new(),
        Some(list) => list
            .as_array()
            .ok_or("suggestions must be a list")?
            .iter()
            .enumerate()
            .map(|(i, item)| Suggestion::from_json(item, duration_s).map_err(|e| format!("suggestions[{i}]: {e}")))
            .collect::<Result<_, _>>()?,
    };
    let gags = match object.get("gags") {
        None => Vec::new(),
        Some(list) => list
            .as_array()
            .ok_or("gags must be a list")?
            .iter()
            .enumerate()
            .map(|(i, item)| GagDraft::from_json(item).map_err(|e| format!("gags[{i}]: {e}")))
            .collect::<Result<_, _>>()?,
    };
    Ok(Input { suggestions, gags })
}

/// Checks running gags about to be created against `file`: each has at least 2 different
/// members, all records of the file, none in a gag already or in another of `drafts`.
pub fn check_gag_drafts(file: &HighlightsFile, drafts: &[GagDraft]) -> Result<(), String> {
    for (i, draft) in drafts.iter().enumerate() {
        let mut distinct: Vec<&String> = Vec::new();
        for m in &draft.members {
            if !distinct.contains(&m) {
                distinct.push(m);
            }
        }
        if distinct.len() < 2 {
            return Err(format!(
                "gags[{i}]: a running gag needs at least 2 different members (got {})",
                distinct.len()
            ));
        }
        for m in distinct {
            if !file.records.iter().any(|r| &r.id == m) {
                return Err(format!("gags[{i}]: {m} is not a record of this recording"));
            }
            if let Some(gag) = file.gags.iter().find(|g| g.members.contains(m)) {
                return Err(format!("gags[{i}]: {m} is already in running gag {}", gag.id));
            }
            if let Some(j) = drafts[..i].iter().position(|d| d.members.contains(m)) {
                return Err(format!("gags[{i}]: {m} is already in a running gag of this call (gags[{j}])"));
            }
        }
    }
    Ok(())
}

/// What a dropped suggestion overlapped by more than half of the shorter range.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Overlap {
    /// An existing record, of any status.
    Record(String),
    /// An earlier suggestion of the same batch that was accepted, by its position in the batch.
    BatchIndex(usize),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Dropped {
    /// The suggestion's position in its batch.
    pub index: usize,
    pub suggestion: Suggestion,
    pub overlaps: Overlap,
}

/// How many records there are of each kind.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct KindCounts {
    pub funny: u32,
    pub hype: u32,
    pub fail: u32,
    pub story: u32,
    pub other: u32,
}

impl KindCounts {
    pub fn of<'a>(records: impl IntoIterator<Item = &'a HighlightRecord>) -> Self {
        let mut counts = Self::default();
        for record in records {
            *match record.kind {
                Kind::Funny => &mut counts.funny,
                Kind::Hype => &mut counts.hype,
                Kind::Fail => &mut counts.fail,
                Kind::Story => &mut counts.story,
                Kind::Other => &mut counts.other,
            } += 1;
        }
        counts
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggested {
    pub added: Vec<HighlightRecord>,
    pub dropped: Vec<Dropped>,
    /// The run this call closed, if it was given `done`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<Run>,
    /// With `done`: the records the closed run counts (`run.suggestions`), by kind.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_added: Option<KindCounts>,
    /// The running gags this call created.
    pub gags: Vec<Gag>,
}

/// The file as it is on disk, with records, runs and fields this build doesn't know kept as
/// their exact text, so that a write never alters what is already there (number formatting,
/// newer fields).
struct Stored {
    /// The version it is written back as: a file in video time stays one, as nothing here knows when
    /// its ranges were true ([`migrate`] converts it).
    version: u32,
    records: Vec<Box<RawValue>>,
    runs: Vec<Box<RawValue>>,
    gags: Vec<Box<RawValue>>,
    /// Every other top-level field except `version`, in key order.
    extra: BTreeMap<String, Box<RawValue>>,
}

impl Default for Stored {
    fn default() -> Self {
        Self { version: VERSION, records: Vec::new(), runs: Vec::new(), gags: Vec::new(), extra: BTreeMap::new() }
    }
}

impl Stored {
    fn from_slice(data: &[u8]) -> Result<Self, serde_json::Error> {
        let version = stored_ranges::version_of(data).unwrap_or_default().max(VIDEO_TIME_VERSION);
        let mut top: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(data)?;
        top.remove("version");
        let mut list = |key: &str| -> Result<Vec<Box<RawValue>>, serde_json::Error> {
            top.remove(key).map_or_else(|| Ok(Vec::new()), |raw| serde_json::from_str(raw.get()))
        };
        let mut records = list("records")?;
        for record in &mut records {
            migrate_record(record)?;
        }
        let runs = list("runs")?;
        let gags = list("gags")?;
        Ok(Self { version, records, runs, gags, extra: top })
    }

    fn render(&self) -> String {
        fn array(out: &mut String, items: &[Box<RawValue>]) {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                out.push_str("    ");
                out.push_str(item.get());
                out.push_str(if i + 1 < items.len() { ",\n" } else { "\n" });
            }
            out.push_str("  ]");
        }
        let mut out = format!("{{\n  \"version\": {},\n  \"records\": ", self.version);
        array(&mut out, &self.records);
        out.push_str(",\n  \"runs\": ");
        array(&mut out, &self.runs);
        if !self.gags.is_empty() {
            out.push_str(",\n  \"gags\": ");
            array(&mut out, &self.gags);
        }
        for (key, value) in &self.extra {
            let key = serde_json::to_string(key).expect("a string is JSON");
            out.push_str(&format!(",\n  {key}: {}", value.get()));
        }
        out.push_str("\n}\n");
        out
    }
}

/// A recording's file opened for a change; nobody else writes it meanwhile.
struct Opened {
    path: PathBuf,
    /// False for a new file, which is empty and only there once it is written.
    exists: bool,
    /// In the caller's video time.
    file: HighlightsFile,
    /// The same file: `file.records` and `stored.records` are one array, read twice, and so are the gags.
    stored: Stored,
    /// What is added to the caller's times to store them.
    shift_s: f64,
    _lock: WriteLock,
}

impl Opened {
    fn write(&self) -> AppResult<()> {
        write_atomic(&self.path, FILE, &self.stored.render())
    }
}

/// Opens the file of `recording`, or a new one. A broken or newer file is [`AppError::Parse`].
fn open(data_dir: &Path, recording: &str, offset_s: f64) -> AppResult<Opened> {
    let lock = stored_ranges::lock(data_dir);
    let path = path(data_dir, recording);
    let data = read(&path, FILE)?;
    let (file, stored) = match &data {
        None => (HighlightsFile::default(), Stored::default()),
        Some(data) => (parse(&path, data, offset_s)?, Stored::from_slice(data).map_err(|e| parse_error(&path, e))?),
    };
    let shift_s = stored_shift(stored.version, offset_s);
    Ok(Opened { path, exists: data.is_some(), file, stored, shift_s, _lock: lock })
}

/// Gives a version 1 record (`startS`, `endS`) its range as its one segment, where `startS` stood
/// and with the times as written; every other record, and every other field, stays as it is.
fn migrate_record(raw: &mut Box<RawValue>) -> Result<(), serde_json::Error> {
    let mut fields: Fields = serde_json::from_str(raw.get())?;
    let find = |fields: &Fields, key: &str| fields.0.iter().position(|(k, _)| k == key);
    if find(&fields, "segments").is_some() {
        return Ok(());
    }
    let (Some(start), Some(end)) = (find(&fields, "startS"), find(&fields, "endS")) else {
        return Ok(());
    };
    let segments = format!(r#"[{{"startS":{},"endS":{}}}]"#, fields.0[start].1.get(), fields.0[end].1.get());
    fields.0[start] = ("segments".to_owned(), RawValue::from_string(segments)?);
    fields.0.remove(end);
    *raw = fields.render().map_err(|e| serde::de::Error::custom(e.to_string()))?;
    Ok(())
}

/// The id number of `h<number>` ids; other ids (hand-written files) don't take part in counting.
fn id_number(id: &str) -> Option<u32> {
    id.strip_prefix('h')?.parse().ok()
}

fn gag_number(id: &str) -> Option<u32> {
    id.strip_prefix('g')?.parse().ok()
}

fn to_raw(value: &impl Serialize) -> AppResult<Box<RawValue>> {
    let text = serde_json::to_string(value).map_err(|e| AppError::Parse(e.to_string().into()))?;
    RawValue::from_string(text).map_err(|e| AppError::Parse(e.to_string().into()))
}

/// Writes `text` to `path` through a `.tmp` file next to it and a rename, so a crash leaves
/// either the old file or the new one.
pub(crate) fn write_atomic(path: &Path, what: &str, text: &str) -> AppResult<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or(Path::new("."));
    let failed = |at: &Path, e: std::io::Error| AppError::Io(file_error(at, &format!("{what} can't be written"), e));
    std::fs::create_dir_all(dir).map_err(|e| failed(dir, e))?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let write = || -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&tmp, path)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        failed(path, e)
    })
}

/// Adds `batch` to the highlights of `recording` as `suggested` records and returns what was
/// added. With `done`, also closes a gather run: a run entry is appended whose count is the
/// records created since the previous run finished (or ever, without one), this batch included.
/// Read-modify-write, last writer wins. Existing records and runs are written back exactly as
/// they were read. A broken or newer file is an error and stays as it is.
pub fn add_suggestions(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    model: &str,
    created_at: &str,
    batch: &[Suggestion],
    done: bool,
) -> AppResult<Suggested> {
    add_suggestions_and_gags(data_dir, recording, offset_s, model, created_at, batch, &[], done)
}

/// [`add_suggestions`], and with `done` also creates the running gags `drafts` in the same
/// write, with new `g<number>` ids that are never reused. Gags are only accepted with `done`; a
/// draft [`check_gag_drafts`] refuses (also when the file changed since the caller read it) is an
/// [`AppError::Conflict`] and nothing is written.
#[allow(clippy::too_many_arguments)]
pub fn add_suggestions_and_gags(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    model: &str,
    created_at: &str,
    batch: &[Suggestion],
    drafts: &[GagDraft],
    done: bool,
) -> AppResult<Suggested> {
    if !drafts.is_empty() && !done {
        return Err(AppError::Conflict("running gags are only accepted with done".to_owned()));
    }
    let mut opened = open(data_dir, recording, offset_s)?;
    let Opened { file, stored, shift_s, .. } = &mut opened;

    check_gag_drafts(file, drafts).map_err(AppError::Conflict)?;

    // Records are never deleted, so the highest number in use is the most that was ever handed out.
    let mut next = file.records.iter().filter_map(|r| id_number(&r.id)).max().map_or(1, |n| n + 1);
    let mut added: Vec<HighlightRecord> = Vec::new();
    // The batch position of each added record, to name it when a later item overlaps it.
    let mut added_at: Vec<usize> = Vec::new();
    let mut dropped: Vec<Dropped> = Vec::new();
    for (index, s) in batch.iter().enumerate() {
        let hit = file
            .records
            .iter()
            .find(|r| segments_overlap(&s.segments, &r.segments))
            .map(|r| Overlap::Record(r.id.clone()))
            .or_else(|| {
                added
                    .iter()
                    .zip(&added_at)
                    .find(|(r, _)| segments_overlap(&s.segments, &r.segments))
                    .map(|(_, &at)| Overlap::BatchIndex(at))
            });
        if let Some(overlaps) = hit {
            dropped.push(Dropped { index, suggestion: s.clone(), overlaps });
            continue;
        }
        let id = format!("h{next}");
        next += 1;
        added.push(HighlightRecord {
            id,
            recording: recording.to_owned(),
            segments: s.segments.clone(),
            kind: s.kind,
            title: s.title.clone(),
            reason: s.reason.clone(),
            quote: s.quote.clone(),
            rank: s.rank,
            status: Status::Suggested,
            model: model.to_owned(),
            created_at: created_at.to_owned(),
            clip: None,
            people: Vec::new(),
            fireshare_url: None,
        });
        added_at.push(index);
    }

    let closed = done.then(|| {
        // Records made after the last run finished. A last run with an unreadable time counts everything.
        let since = file.runs.last().and_then(|r| DateTime::parse_from_rfc3339(&r.finished_at).ok());
        let created_after = |created: &str| match (since, DateTime::parse_from_rfc3339(created)) {
            (Some(since), Ok(created)) => created > since,
            (None, _) => true,
            (Some(_), Err(_)) => false,
        };
        let in_run: Vec<&HighlightRecord> =
            file.records.iter().chain(&added).filter(|r| created_after(&r.created_at)).collect();
        let run = Run { finished_at: created_at.to_owned(), model: model.to_owned(), suggestions: in_run.len() as u32 };
        (run, KindCounts::of(in_run))
    });
    let (run, run_added) = closed.unzip();

    let mut made_gags: Vec<Gag> = Vec::new();
    let mut gags_made = file.last_gag_number();
    for draft in drafts {
        gags_made += 1;
        made_gags.push(Gag {
            id: format!("g{gags_made}"),
            title: draft.title.clone(),
            reason: draft.reason.clone(),
            members: draft.members.clone(),
            model: model.to_owned(),
            created_at: created_at.to_owned(),
            video: None,
            video_members: Vec::new(),
            video_start_s: None,
            fireshare_url: None,
        });
    }

    if !added.is_empty() || run.is_some() {
        for gag in &made_gags {
            stored.gags.push(to_raw(gag)?);
        }
        if !made_gags.is_empty() {
            stored.extra.insert("gagsMade".to_owned(), to_raw(&gags_made)?);
        }
        for record in &added {
            let segments = moved_segments(&record.segments, *shift_s);
            stored.records.push(to_raw(&HighlightRecord { segments, ..record.clone() })?);
        }
        if let Some(run) = &run {
            stored.runs.push(to_raw(run)?);
        }
        opened.write()?;
    }
    Ok(Suggested { added, dropped, run, run_added, gags: made_gags })
}

// ---- Decisions ----

/// One record's fields as their exact text, in file order, so a decision changes only the
/// fields it sets.
struct Fields(Vec<(String, Box<RawValue>)>);

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Fields;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a record object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Fields, A::Error> {
                let mut fields = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    fields.push(entry);
                }
                Ok(Fields(fields))
            }
        }
        deserializer.deserialize_map(Visitor)
    }
}

impl Fields {
    /// Replaces `key`'s value where it stands, or appends it.
    fn set(&mut self, key: &str, value: &impl Serialize) -> AppResult<()> {
        let value = to_raw(value)?;
        match self.0.iter_mut().find(|(k, _)| k == key) {
            Some((_, v)) => *v = value,
            None => self.0.push((key.to_owned(), value)),
        }
        Ok(())
    }

    fn remove(&mut self, key: &str) {
        self.0.retain(|(k, _)| k != key);
    }

    /// Adds `by_s` to the times of a record's segments; whatever else a segment holds stays.
    fn move_segments(&mut self, by_s: f64) -> Result<(), serde_json::Error> {
        let Some((_, value)) = self.0.iter_mut().find(|(k, _)| k == "segments").filter(|_| by_s != 0.0) else {
            return Ok(());
        };
        let mut segments: Vec<serde_json::Map<String, serde_json::Value>> = serde_json::from_str(value.get())?;
        for segment in &mut segments {
            for key in ["startS", "endS"] {
                if let Some(t) = segment.get_mut(key)
                    && let Some(s) = t.as_f64()
                {
                    *t = moved(s, by_s).into();
                }
            }
        }
        *value = RawValue::from_string(serde_json::to_string(&segments)?)?;
        Ok(())
    }

    fn render(&self) -> AppResult<Box<RawValue>> {
        let mut out = String::from("{");
        for (i, (key, value)) in self.0.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str(&serde_json::to_string(key).expect("a string is JSON"));
            out.push(':');
            out.push_str(value.get());
        }
        out.push('}');
        RawValue::from_string(out).map_err(|e| AppError::Parse(e.to_string().into()))
    }
}

/// The segments and title a person saves on a record: the selection and title confirmed on
/// approve, or the ones a record had before, put back by Undo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TitledSegments {
    /// In seconds of video time, in time order.
    pub segments: Vec<Segment>,
    pub title: String,
}

/// What [`approve`] asks its exporter for: the clip of `segments` written to `out`.
#[derive(Debug)]
pub struct ClipRequest<'a> {
    /// The clip file. Its folder exists; a file already there is to be replaced.
    pub out: &'a Path,
    /// The ranges the clip is made of, in time order; at least one.
    pub segments: &'a [Segment],
    /// The highlight's title, for the clip's metadata.
    pub title: &'a str,
}

/// Where the clip of record `id` of `recording` is written: the `clips` folder next to the
/// highlights files, named after both, so approving again replaces it.
pub fn clip_path(data_dir: &Path, recording: &str, id: &str) -> PathBuf {
    data_dir.join("highlights").join("clips").join(format!("{}.{}.mp4", file_stem(recording), file_stem(id)))
}

/// Where the video of `gag` is: its file name in the `clips` folder. Only the file name of
/// `video` counts, so a full path stored by an earlier version still finds the file.
pub fn gag_video_path(data_dir: &Path, recording: &str, gag: &Gag) -> Option<PathBuf> {
    let name = Path::new(gag.video.as_deref()?).file_name()?;
    Some(clip_path(data_dir, recording, "").with_file_name(name))
}

/// What a decision does to the record's `clip`.
enum ClipChange {
    Keep,
    Set(String),
    /// Removes the field and, once the file is written, the clip file it named.
    Delete,
    /// Removes the field; the clip file stays, for the caller to set aside.
    Detach,
}

/// The fields a decision writes besides `status`.
struct RecordEdit<'a> {
    saved: Option<&'a TitledSegments>,
    clip: ClipChange,
    /// The people to save (replacing the earlier ones); `None` keeps them.
    people: Option<&'a [String]>,
    /// The Fireshare link to save (replacing an earlier one); `None` keeps it.
    fireshare_url: Option<&'a str>,
}

const NO_EDIT: RecordEdit<'static> =
    RecordEdit { saved: None, clip: ClipChange::Keep, people: None, fireshare_url: None };

/// Why a decision on a highlight fails that is gone from the file, or whose file is gone. Like the other
/// reasons of the decisions, it doesn't name the highlight: the caller knows it, and says what failed.
pub(crate) fn record_gone() -> AppError {
    AppError::NotFound("It is not on record any more".into())
}

/// The same for a running gag.
pub(crate) fn gag_gone() -> AppError {
    AppError::NotFound("The running gag is not on record any more".into())
}

/// The record `id` of `recording` as the file has it now. A missing file or record is
/// [`AppError::NotFound`]; a broken or newer file is [`AppError::Parse`].
fn find(data_dir: &Path, recording: &str, offset_s: f64, id: &str) -> AppResult<HighlightRecord> {
    load(data_dir, recording, offset_s)?.records.into_iter().find(|r| r.id == id).ok_or_else(record_gone)
}

/// [`AppError::Conflict`] unless `record`'s status is one of `from`.
fn allow(record: &HighlightRecord, from: &[Status]) -> AppResult<()> {
    if from.contains(&record.status) {
        return Ok(());
    }
    let now = match record.status {
        Status::Suggested => "pending",
        Status::Kept => "kept",
        Status::Ignored => "ignored",
    };
    Err(AppError::Conflict(format!("It is {now} now")))
}

/// Moves record `id` of `recording` to status `to` (`None` keeps it) with `change`, if `check`
/// allows it for the record as it is on disk now, and returns it as written. Read-modify-write:
/// the file is read just before writing, so records a gather run added meanwhile survive; every
/// other record, the runs and unknown fields (also the record's own) stay as their exact text. A
/// missing record is [`AppError::NotFound`]; a status `check` refuses (also when it changed on
/// disk since the caller read it) is [`AppError::Conflict`]. Either way, and for a broken or
/// newer file, nothing is written.
fn decide(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
    check: impl FnOnce(&HighlightRecord) -> AppResult<()>,
    to: Option<Status>,
    change: &RecordEdit,
) -> AppResult<HighlightRecord> {
    let mut opened = open(data_dir, recording, offset_s)?;
    let index = opened.file.records.iter().position(|r| r.id == id).ok_or_else(record_gone)?;
    let record = opened.file.records.swap_remove(index);
    check(&record)?;
    let mut fields: Fields =
        serde_json::from_str(opened.stored.records[index].get()).map_err(|e| parse_error(&opened.path, e))?;
    let mut after = record.clone();
    if let Some(to) = to {
        fields.set("status", &to)?;
        after.status = to;
    }
    if let Some(url) = change.fireshare_url {
        fields.set("fireshareUrl", &url)?;
        after.fireshare_url = Some(url.to_owned());
    }
    if let Some(saved) = change.saved {
        let segments = moved_segments(&saved.segments, opened.shift_s);
        fields.set("segments", &segments)?;
        fields.set("title", &saved.title)?;
        (after.segments, after.title) = (moved_segments(&segments, -opened.shift_s), saved.title.clone());
    }
    if let Some(people) = change.people {
        fields.set("people", &people)?;
        after.people = people.to_vec();
    }
    match &change.clip {
        ClipChange::Keep => {}
        ClipChange::Set(clip) => {
            fields.set("clip", clip)?;
            after.clip = Some(clip.clone());
        }
        ClipChange::Delete | ClipChange::Detach => {
            fields.remove("clip");
            after.clip = None;
        }
    }
    opened.stored.records[index] = fields.render()?;
    opened.write()?;
    // Only once the record no longer names it, so a failed write never leaves a kept highlight without footage.
    if let (ClipChange::Delete, Some(clip)) = (&change.clip, &record.clip) {
        remove_clip_file(&named_clip(data_dir, clip));
    }
    Ok(after)
}

/// Deletes a clip file. One that is already gone is fine; one that can't be deleted stays behind as
/// a stray file.
fn remove_clip_file(path: &Path) {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => log::warn!("could not delete {}: {e}", path.display()),
        _ => {}
    }
}

/// Approves record `id`, a suggestion or an ignored one, into a kept highlight with `saved` as
/// its segments and title and `people` (Fireshare tag names, possibly none) as the people in it,
/// replacing the earlier ones. `export` writes the clip (see [`ClipRequest`]); only when it
/// succeeds does the record become `kept`, with `clip` naming the file. Kind, rank, reason,
/// quote, model and creation time stay as they are. `expected` is the status the caller read: a
/// record whose status differs now is a [`AppError::Conflict`], checked before exporting and
/// again before writing. On any error, the exporter's included, the file is unchanged and no
/// clip is left behind.
#[allow(clippy::too_many_arguments)]
pub fn approve(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
    expected: Status,
    saved: &TitledSegments,
    people: &[String],
    export: impl FnOnce(&ClipRequest) -> AppResult<()>,
) -> AppResult<HighlightRecord> {
    let check = |record: &HighlightRecord| {
        allow(record, &[Status::Suggested, Status::Ignored])?;
        allow(record, &[expected])
    };
    check(&find(data_dir, recording, offset_s, id)?)?;
    let out = clip_path(data_dir, recording, id);
    let dir = out.parent().expect("a clip path has a folder");
    std::fs::create_dir_all(dir).map_err(|e| AppError::io(dir.display(), e))?;
    let decided = export(&ClipRequest { out: &out, segments: &saved.segments, title: &saved.title }).and_then(|()| {
        let clip = ClipChange::Set(out.to_string_lossy().into_owned());
        decide(
            data_dir,
            recording,
            offset_s,
            id,
            check,
            Some(Status::Kept),
            &RecordEdit { saved: Some(saved), clip, people: Some(people), fireshare_url: None },
        )
    });
    if decided.is_err() {
        let _ = std::fs::remove_file(&out);
    }
    decided
}

/// Ignores suggestion `id`: it stays on record with Claude's range and title, so a gather run
/// doesn't suggest it again. Only a suggested record can be ignored (a kept one is un-approved).
/// See [`decide`] for errors.
pub fn ignore(data_dir: &Path, recording: &str, offset_s: f64, id: &str) -> AppResult<HighlightRecord> {
    let check = |r: &HighlightRecord| allow(r, &[Status::Suggested]);
    decide(data_dir, recording, offset_s, id, check, Some(Status::Ignored), &NO_EDIT)
}

/// A highlight that was un-approved, with what [`undo_unapprove`] needs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Unapproved {
    /// The record as written: ignored, without a clip.
    pub record: HighlightRecord,
    /// `None` when the clip file was gone already: then there is nothing to undo with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_aside: Option<SetAside>,
}

/// The clip of an un-approved highlight, kept until its Undo is no longer offered. No record names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAside {
    /// The clip as the record named it.
    pub clip: String,
    /// The file's name in the folder of clips set aside.
    pub file: String,
}

/// The clip file a record names; a relative path is taken from the highlights folder.
pub(crate) fn named_clip(data_dir: &Path, clip: &str) -> PathBuf {
    data_dir.join("highlights").join(clip)
}

/// The folder of clips set aside. Inside the `clips` folder, so that a clip only has to be renamed
/// into it, also when that folder is a link to another drive.
fn set_aside_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("highlights").join("clips").join("set-aside")
}

/// Moves the clip a record named into [`set_aside_dir`] under a name of its own, which it returns;
/// `None` when the file is gone. Its modified time stays.
fn set_clip_aside(data_dir: &Path, clip: &str) -> std::io::Result<Option<String>> {
    let from = named_clip(data_dir, clip);
    if !from.try_exists()? {
        return Ok(None);
    }
    let stem = from.file_stem().unwrap_or_default().to_string_lossy();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    // Un-approved twice, a record has two clips set aside for a moment.
    let file = format!("{stem}.{}.mp4", now.as_nanos());
    let dir = set_aside_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    std::fs::rename(&from, dir.join(&file))?;
    Ok(Some(file))
}

/// Un-approves kept highlight `id`: it becomes ignored with the range and title the person saved,
/// and its clip is set aside for [`undo_unapprove`] until [`discard_set_aside`]. If the clip can't be
/// moved (open in a player on Windows), the highlight stays kept. See [`decide`] for errors.
pub fn unapprove(data_dir: &Path, recording: &str, offset_s: f64, id: &str) -> AppResult<Unapproved> {
    let mut clip = None;
    let check = |r: &HighlightRecord| {
        allow(r, &[Status::Kept])?;
        clip.clone_from(&r.clip);
        Ok(())
    };
    let edit = RecordEdit { clip: ClipChange::Detach, ..NO_EDIT };
    let record = decide(data_dir, recording, offset_s, id, check, Some(Status::Ignored), &edit)?;
    let Some(clip) = clip else { return Ok(Unapproved { record, set_aside: None }) };
    // Only once the record no longer names it, so that breaking off in between never leaves a kept
    // highlight without footage.
    match set_clip_aside(data_dir, &clip) {
        Ok(file) => Ok(Unapproved { record, set_aside: file.map(|file| SetAside { clip, file }) }),
        Err(e) => {
            keep_again(data_dir, recording, offset_s, &record, clip.clone())?;
            Err(AppError::Io(Message::new(
                "Its clip could not be moved, perhaps because another program has it open",
                format!("{}: {e}", named_clip(data_dir, &clip).display()),
            )))
        }
    }
}

/// [`AppError::Conflict`] unless `now` is still `unapproved`, the record as un-approving it left it.
/// A link may have come since, from an upload that was still running.
fn still_unapproved(now: &HighlightRecord, unapproved: &HighlightRecord) -> AppResult<()> {
    let rest = |r: &HighlightRecord| HighlightRecord { fireshare_url: None, segments: Vec::new(), ..r.clone() };
    if same_segments(&now.segments, &unapproved.segments) && rest(now) == rest(unapproved) {
        return Ok(());
    }
    Err(AppError::Conflict("It has changed since".into()))
}

/// Whether both are the same footage: times that went through the app can differ in the last digits.
fn same_segments(a: &[Segment], b: &[Segment]) -> bool {
    let same = |x: f64, y: f64| (x - y).abs() <= TOUCH_TOLERANCE_S;
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a.start_s, b.start_s) && same(a.end_s, b.end_s))
}

/// Makes `unapproved` a kept highlight with the clip file `clip` again, if it is still as un-approving left it.
fn keep_again(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    unapproved: &HighlightRecord,
    clip: String,
) -> AppResult<HighlightRecord> {
    let check = |now: &HighlightRecord| still_unapproved(now, unapproved);
    let edit = RecordEdit { clip: ClipChange::Set(clip), ..NO_EDIT };
    decide(data_dir, recording, offset_s, &unapproved.id, check, Some(Status::Kept), &edit)
}

/// Undo of [`unapprove`]: the record is kept again and has its clip file back, both as they were. A
/// record that changed since is an [`AppError::Conflict`], a clip that is no longer set aside is
/// [`AppError::NotFound`]; either way, and on any other error, the record stays as it is.
pub fn undo_unapprove(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    unapproved: &Unapproved,
) -> AppResult<HighlightRecord> {
    let Unapproved { record, set_aside } = unapproved;
    still_unapproved(&find(data_dir, recording, offset_s, &record.id)?, record)?;
    let gone = || AppError::NotFound("Its clip is gone".into());
    let SetAside { clip, file } = set_aside.as_ref().ok_or_else(gone)?;
    let (aside, back) = (set_aside_path(data_dir, file), named_clip(data_dir, clip));
    // The clip first: a kept highlight always has its footage.
    std::fs::rename(&aside, &back).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => gone(),
        _ => AppError::Io(Message::new("Its clip could not be put back", format!("{}: {e}", back.display()))),
    })?;
    keep_again(data_dir, recording, offset_s, record, clip.clone()).inspect_err(|_| {
        if let Err(e) = std::fs::rename(&back, &aside) {
            log::warn!("could not set {} aside again: {e}", back.display());
        }
    })
}

/// Where the clip `file` is set aside. Only the file name counts, so nothing outside the folder is reached.
fn set_aside_path(data_dir: &Path, file: &str) -> PathBuf {
    set_aside_dir(data_dir).join(Path::new(file).file_name().unwrap_or_default())
}

/// Deletes the clip `file` that was set aside, once its Undo is no longer offered. One that is gone
/// already is fine; one that can't be deleted goes with [`clear_set_aside`].
pub fn discard_set_aside(data_dir: &Path, file: &str) {
    remove_clip_file(&set_aside_path(data_dir, file));
}

/// Deletes every clip that is still set aside: at the start of the app, when no Undo is offered.
pub fn clear_set_aside(data_dir: &Path) {
    for entry in std::fs::read_dir(set_aside_dir(data_dir)).into_iter().flatten().flatten() {
        remove_clip_file(&entry.path());
    }
}

/// Puts record `id` back among the suggestions: Undo of an ignore, or of an approve, which also
/// deletes the clip. `put_back` is the range and title the record had before the decision; `None`
/// keeps the ones it has. See [`decide`] for errors.
pub fn restore(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
    put_back: Option<&TitledSegments>,
) -> AppResult<HighlightRecord> {
    let check = |r: &HighlightRecord| allow(r, &[Status::Ignored, Status::Kept]);
    decide(
        data_dir,
        recording,
        offset_s,
        id,
        check,
        Some(Status::Suggested),
        &RecordEdit { saved: put_back, clip: ClipChange::Delete, ..NO_EDIT },
    )
}

/// Records that record `id`'s clip is on Fireshare at `url`, replacing an earlier link. Allowed
/// on any status, since an upload can finish after the record was un-approved or restored; it
/// changes nothing but the link. See [`decide`] for errors.
pub fn record_upload(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
    url: &str,
) -> AppResult<HighlightRecord> {
    let edit = RecordEdit { fireshare_url: Some(url), ..NO_EDIT };
    decide(data_dir, recording, offset_s, id, |_| Ok(()), None, &edit)
}

// ---- Running gags ----

/// The recording's file opened for a change to gag `id`, and the gag's index in it. A missing file or
/// gag is [`AppError::NotFound`]; a broken or newer file is [`AppError::Parse`].
fn open_gag(data_dir: &Path, recording: &str, offset_s: f64, id: &str) -> AppResult<(Opened, usize)> {
    let opened = open(data_dir, recording, offset_s)?;
    let index = opened.file.gags.iter().position(|g| g.id == id).ok_or_else(gag_gone)?;
    Ok((opened, index))
}

/// The fields of gag `index` as stored.
fn gag_fields(opened: &Opened, index: usize) -> AppResult<Fields> {
    serde_json::from_str(opened.stored.gags[index].get()).map_err(|e| parse_error(&opened.path, e))
}

/// Changes gag `id` of `recording` with `edit` and returns it as written. Read-modify-write like
/// the record decisions: everything but the gag's `title` and `members` stays as its exact text.
fn edit_gag(
    data_dir: &Path,
    recording: &str,
    id: &str,
    edit: impl FnOnce(&mut Gag, &HighlightsFile) -> AppResult<()>,
) -> AppResult<Gag> {
    let (mut opened, index) = open_gag(data_dir, recording, 0.0, id)?;
    let before = &opened.file.gags[index];
    let mut after = before.clone();
    edit(&mut after, &opened.file)?;
    let mut fields = gag_fields(&opened, index)?;
    if after.title != before.title {
        fields.set("title", &after.title)?;
    }
    if after.members != before.members {
        fields.set("members", &after.members)?;
    }
    opened.stored.gags[index] = fields.render()?;
    opened.write()?;
    Ok(after)
}

/// Records that gag `id`'s video is the file `video` (its file name is stored), made from the kept `members` and
/// starting at `start_s` ([`Gag::video_start_s`]), replacing an earlier one. The link of the earlier video's upload goes, since it is another video. Changes
/// nothing else; see [`open_gag`] for errors.
pub fn record_gag_video(
    data_dir: &Path,
    recording: &str,
    id: &str,
    video: &Path,
    members: &[String],
    start_s: Option<f64>,
) -> AppResult<Gag> {
    let (mut opened, index) = open_gag(data_dir, recording, 0.0, id)?;
    let mut fields = gag_fields(&opened, index)?;
    let video = video
        .file_name()
        .ok_or_else(|| AppError::Conflict(format!("{} is not a file", video.display())))?
        .to_string_lossy()
        .into_owned();
    fields.set("video", &video)?;
    fields.set("videoMembers", &members)?;
    match start_s {
        Some(start_s) => fields.set("videoStartS", &start_s)?,
        None => fields.remove("videoStartS"),
    }
    fields.remove("fireshareUrl");
    opened.stored.gags[index] = fields.render()?;
    opened.write()?;
    let gag = &opened.file.gags[index];
    Ok(Gag {
        video: Some(video),
        video_members: members.to_vec(),
        video_start_s: start_s,
        fireshare_url: None,
        ..gag.clone()
    })
}

/// Records that gag `id`'s video is on Fireshare at `url`, replacing an earlier link. Changes
/// nothing else; see [`open_gag`] for errors.
pub fn record_gag_upload(data_dir: &Path, recording: &str, id: &str, url: &str) -> AppResult<Gag> {
    let (mut opened, index) = open_gag(data_dir, recording, 0.0, id)?;
    let mut fields = gag_fields(&opened, index)?;
    fields.set("fireshareUrl", &url)?;
    opened.stored.gags[index] = fields.render()?;
    opened.write()?;
    Ok(Gag { fireshare_url: Some(url.to_owned()), ..opened.file.gags[index].clone() })
}

/// Starts a running gag for a person: with `record` as its only member, named like it, without a
/// reason and with [`BY_PERSON`] as its model. A record that is not in the file is
/// [`AppError::NotFound`]; one already in a gag is [`AppError::Conflict`]. Nothing else changes.
pub fn start_gag(data_dir: &Path, recording: &str, record: &str, created_at: &str) -> AppResult<Gag> {
    let mut opened = open(data_dir, recording, 0.0)?;
    let member = opened.file.record_without_gag(record)?;
    let number = opened.file.last_gag_number() + 1;
    let gag = Gag {
        id: format!("g{number}"),
        title: member.title.clone(),
        reason: String::new(),
        members: vec![member.id.clone()],
        model: BY_PERSON.to_owned(),
        created_at: created_at.to_owned(),
        video: None,
        video_members: Vec::new(),
        video_start_s: None,
        fireshare_url: None,
    };
    opened.stored.gags.push(to_raw(&gag)?);
    opened.stored.extra.insert("gagsMade".to_owned(), to_raw(&number)?);
    opened.write()?;
    Ok(gag)
}

/// Renames running gag `id`. An empty title is an [`AppError::Conflict`]. See [`edit_gag`].
pub fn rename_gag(data_dir: &Path, recording: &str, id: &str, title: &str) -> AppResult<Gag> {
    if title.trim().is_empty() {
        return Err(AppError::Conflict("Its name must not be empty".to_owned()));
    }
    edit_gag(data_dir, recording, id, |gag, _| {
        gag.title = title.to_owned();
        Ok(())
    })
}

/// Adds record `record` as the last member of running gag `id`. A record that is not in the file
/// is [`AppError::NotFound`]; one already in a gag (this one too) is [`AppError::Conflict`].
pub fn add_gag_member(data_dir: &Path, recording: &str, id: &str, record: &str) -> AppResult<Gag> {
    edit_gag(data_dir, recording, id, |gag, file| {
        file.record_without_gag(record)?;
        gag.members.push(record.to_owned());
        Ok(())
    })
}

/// Takes `record` out of running gag `id`; the gag stays even with fewer than 2 members left.
/// A record that is not a member is [`AppError::NotFound`].
pub fn remove_gag_member(data_dir: &Path, recording: &str, id: &str, record: &str) -> AppResult<Gag> {
    edit_gag(data_dir, recording, id, |gag, _| {
        let at = gag
            .members
            .iter()
            .position(|m| m == record)
            .ok_or_else(|| AppError::NotFound("It is not in the running gag any more".into()))?;
        gag.members.remove(at);
        Ok(())
    })
}

/// Deletes running gag `id`: only the grouping goes, its members stay as they are. The count of
/// gags ever made stays, so the id is not handed out again.
pub fn delete_gag(data_dir: &Path, recording: &str, id: &str) -> AppResult<()> {
    let (mut opened, index) = open_gag(data_dir, recording, 0.0, id)?;
    opened.stored.gags.remove(index);
    opened.stored.extra.insert("gagsMade".to_owned(), to_raw(&opened.file.last_gag_number())?);
    opened.write()
}

/// Puts `gag`, as it was, back among the file's gags: Undo of [`delete_gag`], in id order. The id
/// being in use or a member being in another gag meanwhile is an [`AppError::Conflict`], and so is
/// a member that is not a record; nothing is written then.
pub fn restore_gag(data_dir: &Path, recording: &str, gag: &Gag) -> AppResult<Gag> {
    let mut opened = open(data_dir, recording, 0.0)?;
    if !opened.exists {
        return Err(AppError::NotFound("The recording has no highlights any more".into()));
    }
    let Opened { file, stored, .. } = &mut opened;
    if file.gags.iter().any(|g| g.id == gag.id) {
        return Err(AppError::Conflict("It is there already".into()));
    }
    for member in &gag.members {
        let Some(record) = file.records.iter().find(|r| &r.id == member) else {
            return Err(AppError::Conflict("One of its members is not on record any more".into()));
        };
        if let Some(holder) = file.gags.iter().find(|g| g.members.contains(member)) {
            return Err(AppError::Conflict(format!("“{}” is in “{}” now", record.title, holder.title)));
        }
    }
    let number = gag_number(&gag.id);
    let at = file.gags.iter().position(|g| gag_number(&g.id) > number).unwrap_or(file.gags.len());
    stored.gags.insert(at, to_raw(gag)?);
    opened.write()?;
    Ok(gag.clone())
}

/// Ignores the members of running gag `id` that are still suggested, in one write, and returns
/// them as written (in member order). Kept and ignored members are left as they are.
pub fn ignore_rest_of_gag(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
) -> AppResult<Vec<HighlightRecord>> {
    let (mut opened, index) = open_gag(data_dir, recording, offset_s, id)?;
    let Opened { path, file, stored, .. } = &mut opened;
    let mut changed = Vec::new();
    for member in &file.gags[index].members {
        let Some(at) = file.records.iter().position(|r| &r.id == member && r.status == Status::Suggested) else {
            continue;
        };
        let mut fields: Fields = serde_json::from_str(stored.records[at].get()).map_err(|e| parse_error(path, e))?;
        fields.set("status", &Status::Ignored)?;
        stored.records[at] = fields.render()?;
        changed.push(HighlightRecord { status: Status::Ignored, ..file.records[at].clone() });
    }
    if !changed.is_empty() {
        opened.write()?;
    }
    Ok(changed)
}

/// Whether any segment of `a` overlaps any segment of `b` by the rule below.
fn segments_overlap(a: &[Segment], b: &[Segment]) -> bool {
    a.iter().any(|x| b.iter().any(|y| overlaps_too_much(x.start_s, x.end_s, y.start_s, y.end_s)))
}

/// The overlap rule: the ranges' intersection is more than half of the shorter range.
/// Exactly half is not too much; ranges that only touch don't overlap at all.
fn overlaps_too_much(a_start: f64, a_end: f64, b_start: f64, b_end: f64) -> bool {
    let intersection = a_end.min(b_end) - a_start.max(b_start);
    let shorter = (a_end - a_start).min(b_end - b_start);
    intersection > 0.0 && intersection * 2.0 > shorter
}
