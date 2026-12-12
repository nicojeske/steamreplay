use std::io::Read;

use chrono::SecondsFormat;
use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::highlights::{self, Record, Run, Suggested};

use super::find_recording;
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
pub struct Listed {
    records: Vec<Record>,
    runs: Vec<Run>,
}

/// Every record (in time order) and run of a recording. No file means empty lists.
pub fn list(env: &Env, recording: &str) -> CliResult<Listed> {
    let settings = Settings::read(&env.data_dir)?;
    let rec = find_recording(env, &settings, recording)?;
    let file = highlights::load(&env.data_dir, &rec.id)?;
    Ok(Listed { records: file.records_by_time(), runs: file.runs })
}

/// Adds the suggestions on `stdin` to a recording as `suggested` records. With `done`, closes the
/// gather run afterwards, and the suggestions may be empty.
pub fn suggest(env: &Env, recording: &str, model: &str, done: bool, stdin: &mut dyn Read) -> CliResult<Suggested> {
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
    Ok(highlights::add_suggestions(&env.data_dir, &rec.id, model, &created_at, &batch, done)?)
}
