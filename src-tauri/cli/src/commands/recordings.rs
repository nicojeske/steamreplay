use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use clap::{Args, ValueEnum};
use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::highlights::{self, Status};
use steamreplay_core::steam::locate;
use steamreplay_core::steam::recordings::{self, SessionKind, SessionSummary};

use super::discover;
use crate::{CliError, CliResult, Env};

#[derive(Clone, Copy, ValueEnum)]
pub enum KindFilter {
    Background,
    Clip,
}

impl KindFilter {
    fn matches(self, kind: SessionKind) -> bool {
        matches!(
            (self, kind),
            (Self::Background, SessionKind::Background) | (Self::Clip, SessionKind::Clip)
        )
    }
}

#[derive(Args)]
pub struct RecordingsArgs {
    /// Only background recordings or only Steam-saved clips.
    #[arg(long, value_enum)]
    kind: Option<KindFilter>,
    /// Only recordings at least this many seconds long.
    #[arg(long, value_name = "SECONDS")]
    min_length: Option<f64>,
    /// Only recordings from the last N days (counted back from now).
    #[arg(long, conflicts_with_all = ["since", "until"])]
    days: Option<u32>,
    /// Only recordings from this date (YYYY-MM-DD) on, inclusive.
    #[arg(long, value_name = "DATE", value_parser = parse_date)]
    since: Option<NaiveDate>,
    /// Only recordings up to this date (YYYY-MM-DD), inclusive.
    #[arg(long, value_name = "DATE", value_parser = parse_date)]
    until: Option<NaiveDate>,
    /// Only games whose name contains this text, ignoring case.
    #[arg(long)]
    game: Option<String>,
}

fn parse_date(s: &str) -> Result<NaiveDate, String> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| format!("'{s}' is not a date like 2026-10-15"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    id: String,
    kind: SessionKind,
    game: String,
    app_id: String,
    started_at: String,
    duration_s: f64,
    marker_count: u32,
    /// The evening's date: recordings that start before 06:00 count to the previous day.
    gaming_night: String,
    gathered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_run_at: Option<String>,
    counts: Counts,
}

#[derive(Serialize, Default)]
struct Counts {
    suggested: u32,
    kept: u32,
    ignored: u32,
}

const START_FORMAT: &str = "%Y-%m-%dT%H:%M:%S";

/// The recordings the app would show, newest first, narrowed by the filters.
pub fn recordings(env: &Env, args: &RecordingsArgs) -> CliResult<Vec<Item>> {
    if let (Some(since), Some(until)) = (args.since, args.until)
        && since > until
    {
        return Err(CliError::Usage(format!(
            "--since {since} is after --until {until}"
        )));
    }
    let settings = Settings::read(&env.data_dir)?;
    let found = discover(env, &settings);
    let names = locate::read_game_names(&found.steam_roots);
    let game = args.game.as_ref().map(|g| g.to_lowercase());
    let cutoff = args
        .days
        .map(|d| env.now.naive_local() - TimeDelta::days(i64::from(d)));

    let mut out = Vec::new();
    for s in recordings::list_sessions(&found.accounts, &names) {
        let Ok(started) = NaiveDateTime::parse_from_str(&s.started_at, START_FORMAT) else {
            continue;
        };
        let keep = args.kind.is_none_or(|k| k.matches(s.kind))
            && args.min_length.is_none_or(|m| s.duration_s >= m)
            && cutoff.is_none_or(|c| started >= c)
            && args.since.is_none_or(|d| started.date() >= d)
            && args.until.is_none_or(|d| started.date() <= d)
            && game
                .as_ref()
                .is_none_or(|g| s.game_name.to_lowercase().contains(g));
        if keep {
            out.push(item(env, s, started)?);
        }
    }
    Ok(out)
}

fn item(env: &Env, s: SessionSummary, started: NaiveDateTime) -> CliResult<Item> {
    let file = highlights::load(&env.data_dir, &s.id)?;
    let mut counts = Counts::default();
    for r in &file.records {
        match r.status {
            Status::Suggested => counts.suggested += 1,
            Status::Kept => counts.kept += 1,
            Status::Ignored => counts.ignored += 1,
        }
    }
    let night = if started.time() < NaiveTime::from_hms_opt(6, 0, 0).expect("06:00") {
        started.date().pred_opt().unwrap_or(started.date())
    } else {
        started.date()
    };
    Ok(Item {
        id: s.id,
        kind: s.kind,
        game: s.game_name,
        app_id: s.app_id,
        started_at: s.started_at,
        duration_s: s.duration_s,
        marker_count: s.marker_count,
        gaming_night: night.to_string(),
        gathered: !file.runs.is_empty(),
        last_run_at: file.runs.last().map(|r| r.finished_at.clone()),
        counts,
    })
}
