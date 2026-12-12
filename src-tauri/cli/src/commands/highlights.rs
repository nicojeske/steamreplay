use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::highlights::{self, Record, Run};

use super::find_recording;
use crate::{CliResult, Env};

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
