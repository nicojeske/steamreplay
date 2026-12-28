use std::io::Read;

use chrono::{DateTime, FixedOffset, SecondsFormat};
use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::context::format_range;
use steamreplay_core::highlights::{self, Gag, HighlightRecord, Kind, KindCounts, Overlap, Run, Segment, Suggested};

use super::{find_recording, since_pages};
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Listed {
    records: Vec<HighlightRecord>,
    runs: Vec<Run>,
    gags: Vec<Gag>,
    /// Every record of the recording, whatever `--since` left out: a gag line shows all its members.
    #[serde(skip)]
    all_records: Vec<HighlightRecord>,
    /// The `--since` instant, if given.
    #[serde(skip)]
    since: Option<DateTime<FixedOffset>>,
}

/// Every record (in time order) and run of a recording. No file means empty lists. With `since`
/// (RFC 3339), only records created at or after that instant; runs are always all listed.
pub fn list(env: &Env, recording: &str, since: Option<&str>) -> CliResult<Listed> {
    let since = since.map(parse_since).transpose()?;
    let settings = Settings::read(&env.data_dir)?;
    let rec = find_recording(env, &settings, recording)?;
    let file = highlights::load(&env.data_dir, &rec.id, rec.offset_s)?;
    let mut records = file.records_by_time();
    let all_records = records.clone();
    if let Some(since) = since {
        // A stored time that does not parse cannot be shown to be recent, so it is left out.
        records.retain(|r| DateTime::parse_from_rfc3339(&r.created_at).is_ok_and(|t| t >= since));
    }
    Ok(Listed { records, runs: file.runs, gags: file.gags, all_records, since })
}

impl Listed {
    /// The records as plain text, one `mm:ss–mm:ss | kind | rank | title` line each, in the order
    /// held; the segments of a record are joined with ` + `. After them, one
    /// `gag | title | member ranges` line per running gag, its members in time order and
    /// comma-separated. Under `--since`, a gag is printed when it was created at or after that
    /// instant or has a member listed, and then with all its members, listed or not.
    pub fn lines(&self) -> String {
        let times = |r: &HighlightRecord| -> String {
            let times: Vec<String> = r.segments.iter().map(|s| format_range(s.start_s, s.end_s)).collect();
            times.join(" + ")
        };
        let mut out: String = self
            .records
            .iter()
            .map(|r| {
                let kind =
                    serde_json::to_value(r.kind).ok().and_then(|k| k.as_str().map(str::to_owned)).unwrap_or_default();
                format!("{} | {kind} | {} | {}\n", times(r), r.rank, r.title)
            })
            .collect();
        for gag in &self.gags {
            let mut members: Vec<&HighlightRecord> =
                gag.members.iter().filter_map(|id| self.all_records.iter().find(|r| &r.id == id)).collect();
            let shown = self.since.is_none_or(|since| {
                DateTime::parse_from_rfc3339(&gag.created_at).is_ok_and(|t| t >= since)
                    || members.iter().any(|m| self.records.iter().any(|r| r.id == m.id))
            });
            if members.is_empty() || !shown {
                continue;
            }
            members.sort_by(|a, b| a.start_s().total_cmp(&b.start_s()));
            let ranges: Vec<String> = members.into_iter().map(times).collect();
            out.push_str(&format!("gag | {} | {}\n", gag.title, ranges.join(", ")));
        }
        out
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
    /// The running gags this call created.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    gags: Vec<CreatedGag>,
}

/// A running gag as `suggest` reports it: the id the caller needs; title and members it sent.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedGag {
    id: String,
    title: String,
    members: Vec<String>,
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
        let gags = s.gags.into_iter().map(|g| CreatedGag { id: g.id, title: g.title, members: g.members }).collect();
        Self { added, dropped, run: s.run, run_added: s.run_added, gags }
    }
}

/// Adds the suggestions on `stdin` (a list, or `{suggestions, gags}`) to a recording as
/// `suggested` records. With `done`, closes the gather run afterwards, creates the running gags,
/// and the suggestions may be empty. Their times, and those of the reply, are the ones of the pages
/// with `offset` (see [`since_pages`]); a suggestion whose footage was trimmed since is stored all the same.
pub fn suggest(
    env: &Env,
    recording: &str,
    model: &str,
    done: bool,
    offset: Option<f64>,
    stdin: &mut dyn Read,
) -> CliResult<SuggestReply> {
    let settings = Settings::read(&env.data_dir)?;
    let rec = find_recording(env, &settings, recording)?;
    if model.trim().is_empty() {
        return Err(CliError::Usage("--model must not be empty".into()));
    }
    let offset_s = offset.unwrap_or(rec.offset_s);
    // The recording's end, in the caller's times.
    let duration_s = rec.duration_s - since_pages(&rec, offset);
    let mut input = String::new();
    stdin.read_to_string(&mut input).map_err(|e| CliError::Usage(format!("could not read stdin: {e}")))?;
    // Empty input and `[]` both mean "no suggestions", which is only an answer to give with `--done`.
    let highlights::Input { suggestions: batch, gags } = if input.trim().is_empty() {
        highlights::Input { suggestions: Vec::new(), gags: Vec::new() }
    } else {
        highlights::parse_input(&input, duration_s).map_err(CliError::Invalid)?
    };
    if !gags.is_empty() && !done {
        return Err(CliError::Invalid("running gags are only accepted with --done, in the closing call".into()));
    }
    if batch.is_empty() && !done {
        return Err(CliError::Invalid("no suggestions on stdin (an empty list is only allowed with --done)".into()));
    }
    if !gags.is_empty() {
        let file = highlights::load(&env.data_dir, &rec.id, offset_s)?;
        highlights::check_gag_drafts(&file, &gags).map_err(CliError::Invalid)?;
    }
    let created_at = env.now.to_rfc3339_opts(SecondsFormat::AutoSi, false);
    let stored = highlights::add_suggestions_and_gags(
        &env.data_dir,
        &rec.id,
        offset_s,
        model,
        &created_at,
        &batch,
        &gags,
        done,
    )?;
    Ok(stored.into())
}
