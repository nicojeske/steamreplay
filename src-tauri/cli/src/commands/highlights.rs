use std::io::Read;

use chrono::{DateTime, FixedOffset, SecondsFormat};
use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::context::format_time;
use steamreplay_core::highlights::{self, HighlightRecord, Kind, KindCounts, Overlap, Run, Segment, Suggested};

use super::find_recording;
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Listed {
    records: Vec<HighlightRecord>,
    runs: Vec<Run>,
}

/// Every record (in time order) and run of a recording. No file means empty lists. With `since`
/// (RFC 3339), only records created at or after that instant; runs are always all listed.
pub fn list(env: &Env, recording: &str, since: Option<&str>) -> CliResult<Listed> {
    let since = since.map(parse_since).transpose()?;
    let settings = Settings::read(&env.data_dir)?;
    let rec = find_recording(env, &settings, recording)?;
    let file = highlights::load(&env.data_dir, &rec.id)?;
    let mut records = file.records_by_time();
    if let Some(since) = since {
        // A stored time that does not parse cannot be shown to be recent, so it is left out.
        records.retain(|r| DateTime::parse_from_rfc3339(&r.created_at).is_ok_and(|t| t >= since));
    }
    Ok(Listed { records, runs: file.runs })
}

impl Listed {
    /// The records as plain text, one `mm:ss–mm:ss | kind | rank | title` line each, in the order
    /// held; the segments of a record are joined with ` + `.
    pub fn lines(&self) -> String {
        self.records
            .iter()
            .map(|r| {
                let kind =
                    serde_json::to_value(r.kind).ok().and_then(|k| k.as_str().map(str::to_owned)).unwrap_or_default();
                let times: Vec<String> =
                    r.segments.iter().map(|s| format!("{}–{}", format_time(s.start_s), format_time(s.end_s))).collect();
                format!("{} | {kind} | {} | {}\n", times.join(" + "), r.rank, r.title)
            })
            .collect()
    }
}

/// Reads `--since`: an RFC 3339 time with an offset, as `date -Iseconds` prints it.
fn parse_since(since: &str) -> CliResult<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(since).map_err(|e| {
        CliError::Usage(format!("--since must be an RFC 3339 time with an offset, like 2026-10-16T10:00:00+02:00: {e}"))
    })
}

/// A stored suggestion as `suggest` reports it: the caller sent the title, reason and quote
/// itself, so only what the store decided (the id) and what places the record come back.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedRecord {
    id: String,
    segments: Vec<Segment>,
    kind: Kind,
    rank: u8,
}

/// A suggestion that was not stored, by its position in the batch.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedSuggestion {
    index: usize,
    segments: Vec<Segment>,
    overlaps: Overlap,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestReply {
    added: Vec<AddedRecord>,
    dropped: Vec<DroppedSuggestion>,
    /// The run this call closed, as stored, if it was given `--done`.
    #[serde(skip_serializing_if = "Option::is_none")]
    run: Option<Run>,
    /// With `--done`: the records the closed run counts, by kind.
    #[serde(skip_serializing_if = "Option::is_none")]
    run_added: Option<KindCounts>,
}

impl From<Suggested> for SuggestReply {
    fn from(s: Suggested) -> Self {
        let added = s
            .added
            .into_iter()
            .map(|r| AddedRecord { id: r.id, segments: r.segments, kind: r.kind, rank: r.rank })
            .collect();
        let dropped = s
            .dropped
            .into_iter()
            .map(|d| DroppedSuggestion { index: d.index, segments: d.suggestion.segments, overlaps: d.overlaps })
            .collect();
        Self { added, dropped, run: s.run, run_added: s.run_added }
    }
}

/// Adds the suggestions on `stdin` to a recording as `suggested` records. With `done`, closes the
/// gather run afterwards, and the suggestions may be empty.
pub fn suggest(env: &Env, recording: &str, model: &str, done: bool, stdin: &mut dyn Read) -> CliResult<SuggestReply> {
    let settings = Settings::read(&env.data_dir)?;
    let rec = find_recording(env, &settings, recording)?;
    if model.trim().is_empty() {
        return Err(CliError::Usage("--model must not be empty".into()));
    }
    let mut input = String::new();
    stdin.read_to_string(&mut input).map_err(|e| CliError::Usage(format!("could not read stdin: {e}")))?;
    // Empty input and `[]` both mean "no suggestions", which is only an answer to give with `--done`.
    let batch = if input.trim().is_empty() {
        Vec::new()
    } else {
        highlights::parse_batch(&input, rec.duration_s).map_err(CliError::Invalid)?
    };
    if batch.is_empty() && !done {
        return Err(CliError::Invalid("no suggestions on stdin (an empty list is only allowed with --done)".into()));
    }
    let created_at = env.now.to_rfc3339_opts(SecondsFormat::AutoSi, false);
    Ok(highlights::add_suggestions(&env.data_dir, &rec.id, model, &created_at, &batch, done)?.into())
}
