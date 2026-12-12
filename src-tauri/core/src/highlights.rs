//! The highlights store: one versioned JSON file per recording at
//! `<data dir>/highlights/<file stem>.highlights.json`, shared by the app and the CLI.
//!
//! Unlike labels, a broken file is never treated as empty: a file that fails to parse or has a
//! newer `version` than [`VERSION`] is an [`AppError::Parse`], so nothing is overwritten by accident.
//! Writes are read-modify-write with a `.tmp` file and a rename, through `Stored`, which keeps
//! existing records, runs and unknown fields as their exact text.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::steam::recordings::file_stem;

/// The file format version this build reads and writes.
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Funny,
    Hype,
    Fail,
    Story,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Suggested,
    Kept,
    Ignored,
}

/// One suggested moment and what became of it. `id` is unique in its file and never reused or changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    /// The recording id this record belongs to.
    pub recording: String,
    /// Seconds from the recording's start.
    #[specta(type = specta_typescript::Number)]
    pub start_s: f64,
    #[specta(type = specta_typescript::Number)]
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

    /// A recording is gathered once it has a finished run.
    pub fn is_gathered(&self) -> bool {
        !self.runs.is_empty()
    }

    /// When the latest run finished.
    pub fn last_run_at(&self) -> Option<&str> {
        self.runs.last().map(|r| r.finished_at.as_str())
    }

    /// The records in time order (stable for equal start times).
    pub fn records_by_time(&self) -> Vec<Record> {
        let mut records = self.records.clone();
        records.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
        records
    }
}

/// What the app shows of a recording's highlights.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// In time order.
    pub records: Vec<Record>,
    pub counts: StatusCounts,
    /// Whether a gather run has finished; tells "never gathered" from "gathered, no suggestions".
    pub gathered: bool,
}

/// The records of recording `id` with its counts and gathered state. A file that can't be read
/// or is from a newer version is an error, never an empty listing.
pub fn list(data_dir: &Path, id: &str) -> AppResult<Listing> {
    let file = load(data_dir, id)?;
    Ok(Listing { records: file.records_by_time(), counts: file.counts(), gathered: file.is_gathered() })
}

/// Where the highlights of recording `id` live.
pub fn path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("highlights").join(format!("{}.highlights.json", file_stem(id)))
}

/// The highlights of recording `id`; empty when there is no file yet.
/// A file that can't be read as such, or is from a newer version, is an error.
pub fn load(data_dir: &Path, id: &str) -> AppResult<HighlightsFile> {
    let path = path(data_dir, id);
    match read(&path)? {
        Some(data) => parse(&path, &data),
        None => Ok(HighlightsFile::default()),
    }
}

fn read(path: &Path) -> AppResult<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::io(path.display(), e)),
    }
}

fn parse_error(path: &Path, e: serde_json::Error) -> AppError {
    AppError::Parse(format!("{}: {e}", path.display()))
}

fn parse(path: &Path, data: &[u8]) -> AppResult<HighlightsFile> {
    let value: serde_json::Value = serde_json::from_slice(data).map_err(|e| parse_error(path, e))?;
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64)
        && version > u64::from(VERSION)
    {
        return Err(AppError::Parse(format!(
            "{}: file version {version} is newer than this build knows ({VERSION})",
            path.display()
        )));
    }
    serde_json::from_value(value).map_err(|e| parse_error(path, e))
}

// ---- Writing ----

/// One suggestion as Claude sends it: a cut range in seconds from the recording's start.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub start_s: f64,
    pub end_s: f64,
    pub kind: Kind,
    pub title: String,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// 1 to 5.
    pub rank: u8,
}

impl Suggestion {
    /// Reads and checks one suggestion for a recording of `duration_s` seconds. The error names
    /// the offending field.
    pub fn from_json(value: &serde_json::Value, duration_s: f64) -> Result<Self, String> {
        let object = value.as_object().ok_or("must be an object")?;
        // A time is seconds as a number, or a string `parse_time` reads (`"754"`, `"12:34"`, `"1:02:03"`).
        let time = |field: &str| -> Result<f64, String> {
            let not_a_time = || format!("{field} must be a number or a time like 12:34");
            match object.get(field) {
                Some(serde_json::Value::String(text)) => {
                    crate::context::parse_time(text).map_err(|e| format!("{field}: {e}"))
                }
                Some(v) => v.as_f64().ok_or_else(not_a_time),
                None => Err(not_a_time()),
            }
        };
        let text = |field: &str| -> Result<String, String> {
            let text =
                object.get(field).and_then(serde_json::Value::as_str).ok_or_else(|| format!("{field} must be text"))?;
            if text.trim().is_empty() {
                return Err(format!("{field} must not be empty"));
            }
            Ok(text.to_owned())
        };
        let start_s = time("startS")?;
        let end_s = time("endS")?;
        if start_s < 0.0 {
            return Err(format!("startS must not be negative (got {start_s})"));
        }
        if end_s <= start_s {
            return Err(format!("endS must be after startS (got {start_s} to {end_s})"));
        }
        if end_s > duration_s {
            return Err(format!("endS is past the end of the recording ({end_s} > {duration_s})"));
        }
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
        Ok(Self { start_s, end_s, kind, title: text("title")?, reason: text("reason")?, quote, rank })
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
    pub suggestion: Suggestion,
    pub overlaps: Overlap,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Suggested {
    pub added: Vec<Record>,
    pub dropped: Vec<Dropped>,
    /// The run this call closed, if it was given `done`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<Run>,
}

/// The file as it is on disk, with records, runs and fields this build doesn't know kept as
/// their exact text, so that a write never alters what is already there (number formatting,
/// newer fields).
#[derive(Default)]
struct Stored {
    records: Vec<Box<RawValue>>,
    runs: Vec<Box<RawValue>>,
    /// Every other top-level field except `version`, in key order.
    extra: BTreeMap<String, Box<RawValue>>,
}

impl Stored {
    fn from_slice(data: &[u8]) -> Result<Self, serde_json::Error> {
        let mut top: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(data)?;
        top.remove("version");
        let mut list = |key: &str| -> Result<Vec<Box<RawValue>>, serde_json::Error> {
            top.remove(key).map_or_else(|| Ok(Vec::new()), |raw| serde_json::from_str(raw.get()))
        };
        let records = list("records")?;
        let runs = list("runs")?;
        Ok(Self { records, runs, extra: top })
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
        let mut out = format!("{{\n  \"version\": {VERSION},\n  \"records\": ");
        array(&mut out, &self.records);
        out.push_str(",\n  \"runs\": ");
        array(&mut out, &self.runs);
        for (key, value) in &self.extra {
            let key = serde_json::to_string(key).expect("a string is JSON");
            out.push_str(&format!(",\n  {key}: {}", value.get()));
        }
        out.push_str("\n}\n");
        out
    }
}

/// The id number of `h<number>` ids; other ids (hand-written files) don't take part in counting.
fn id_number(id: &str) -> Option<u32> {
    id.strip_prefix('h')?.parse().ok()
}

fn to_raw(value: &impl Serialize) -> AppResult<Box<RawValue>> {
    let text = serde_json::to_string(value).map_err(|e| AppError::Parse(e.to_string()))?;
    RawValue::from_string(text).map_err(|e| AppError::Parse(e.to_string()))
}

/// Writes `text` to `path` through a `.tmp` file next to it and a rename, so a crash leaves
/// either the old file or the new one.
fn write_atomic(path: &Path, text: &str) -> AppResult<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir).map_err(|e| AppError::io(dir.display(), e))?;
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
        AppError::io(path.display(), e)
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
    model: &str,
    created_at: &str,
    batch: &[Suggestion],
    done: bool,
) -> AppResult<Suggested> {
    let path = path(data_dir, recording);
    let data = read(&path)?;
    let (file, mut stored) = match &data {
        None => (HighlightsFile::default(), Stored::default()),
        Some(data) => {
            let file = parse(&path, data)?;
            (file, Stored::from_slice(data).map_err(|e| parse_error(&path, e))?)
        }
    };

    // Records are never deleted, so the highest number in use is the most that was ever handed out.
    let mut next = file.records.iter().filter_map(|r| id_number(&r.id)).max().map_or(1, |n| n + 1);
    let mut added: Vec<Record> = Vec::new();
    // The batch position of each added record, to name it when a later item overlaps it.
    let mut added_at: Vec<usize> = Vec::new();
    let mut dropped: Vec<Dropped> = Vec::new();
    for (index, s) in batch.iter().enumerate() {
        let hit = file
            .records
            .iter()
            .find(|r| overlaps_too_much(s.start_s, s.end_s, r.start_s, r.end_s))
            .map(|r| Overlap::Record(r.id.clone()))
            .or_else(|| {
                added
                    .iter()
                    .zip(&added_at)
                    .find(|(r, _)| overlaps_too_much(s.start_s, s.end_s, r.start_s, r.end_s))
                    .map(|(_, &at)| Overlap::BatchIndex(at))
            });
        if let Some(overlaps) = hit {
            dropped.push(Dropped { suggestion: s.clone(), overlaps });
            continue;
        }
        let id = format!("h{next}");
        next += 1;
        added.push(Record {
            id,
            recording: recording.to_owned(),
            start_s: s.start_s,
            end_s: s.end_s,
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

    let run = done.then(|| {
        // Records made after the last run finished. A last run with an unreadable time counts everything.
        let since = file.runs.last().and_then(|r| DateTime::parse_from_rfc3339(&r.finished_at).ok());
        let created_after = |created: &str| match (since, DateTime::parse_from_rfc3339(created)) {
            (Some(since), Ok(created)) => created > since,
            (None, _) => true,
            (Some(_), Err(_)) => false,
        };
        let suggestions = file.records.iter().chain(&added).filter(|r| created_after(&r.created_at)).count();
        Run { finished_at: created_at.to_owned(), model: model.to_owned(), suggestions: suggestions as u32 }
    });

    if !added.is_empty() || run.is_some() {
        for record in &added {
            stored.records.push(to_raw(record)?);
        }
        if let Some(run) = &run {
            stored.runs.push(to_raw(run)?);
        }
        write_atomic(&path, &stored.render())?;
    }
    Ok(Suggested { added, dropped, run })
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
        RawValue::from_string(out).map_err(|e| AppError::Parse(e.to_string()))
    }
}

/// Moves record `id` of `recording` from one of the statuses in `from` to `to` and returns it
/// as written. Read-modify-write: the file is read just before writing, so records a gather run
/// added meanwhile survive; every other record, the runs and unknown fields stay as their exact
/// text. A missing record is [`AppError::NotFound`]; a record whose status doesn't allow the
/// decision (also when it changed on disk since the caller read it) is [`AppError::Conflict`].
/// Either way, and for a broken or newer file, nothing is written.
fn decide(data_dir: &Path, recording: &str, id: &str, verb: &str, from: &[Status], to: Status) -> AppResult<Record> {
    let path = path(data_dir, recording);
    let not_found = || AppError::NotFound(format!("highlight {id} of {recording} is not on record (any more)"));
    let data = read(&path)?.ok_or_else(not_found)?;
    let file = parse(&path, &data)?;
    let mut stored = Stored::from_slice(&data).map_err(|e| parse_error(&path, e))?;
    // `file.records` and `stored.records` are the same array, read twice.
    let index = file.records.iter().position(|r| r.id == id).ok_or_else(not_found)?;
    let record = &file.records[index];
    if !from.contains(&record.status) {
        return Err(AppError::Conflict(format!(
            "highlight {id} is {}; only a {} one can be {verb}",
            status_name(record.status),
            from.iter().map(|&s| status_name(s)).collect::<Vec<_>>().join(" or ")
        )));
    }
    let mut fields: Fields = serde_json::from_str(stored.records[index].get()).map_err(|e| parse_error(&path, e))?;
    fields.set("status", &to)?;
    stored.records[index] = fields.render()?;
    write_atomic(&path, &stored.render())?;
    Ok(Record { status: to, ..record.clone() })
}

fn status_name(status: Status) -> &'static str {
    match status {
        Status::Suggested => "suggested",
        Status::Kept => "kept",
        Status::Ignored => "ignored",
    }
}

/// Ignores suggestion `id`: it stays on record with Claude's range and title, so a gather run
/// doesn't suggest it again. Only a suggested record can be ignored (a kept one is un-approved).
/// See [`decide`] for errors.
pub fn ignore(data_dir: &Path, recording: &str, id: &str) -> AppResult<Record> {
    decide(data_dir, recording, id, "ignored", &[Status::Suggested], Status::Ignored)
}

/// Puts ignored record `id` back among the suggestions (Undo of an ignore). A kept one is
/// un-approved first. See [`decide`] for errors.
pub fn restore(data_dir: &Path, recording: &str, id: &str) -> AppResult<Record> {
    decide(data_dir, recording, id, "restored", &[Status::Ignored], Status::Suggested)
}

/// The overlap rule: the ranges' intersection is more than half of the shorter range.
/// Exactly half is not too much; ranges that only touch don't overlap at all.
fn overlaps_too_much(a_start: f64, a_end: f64, b_start: f64, b_end: f64) -> bool {
    let intersection = a_end.min(b_end) - a_start.max(b_start);
    let shorter = (a_end - a_start).min(b_end - b_start);
    intersection > 0.0 && intersection * 2.0 > shorter
}
