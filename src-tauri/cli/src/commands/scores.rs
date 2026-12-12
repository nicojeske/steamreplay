use std::collections::BTreeMap;
use std::ops::Range;

use serde::Serialize;
use steamreplay_core::app::Settings;
use steamreplay_core::media;
use steamreplay_core::signals::{Signal, Signals};

use super::{Work, ensure_chunks, find_detail, threads_or_default};
use crate::{CliError, CliResult, Env};

/// The most values per curve `scores` answers with, so a reply can't flood the reader's context.
const MAX_SECONDS: usize = 600;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scored {
    recording: String,
    from_s: f64,
    to_s: f64,
    hz: u32,
    signals: BTreeMap<&'static str, Curve>,
}

/// One value per second; `None` (null) in missing footage.
#[derive(Serialize)]
struct Curve {
    raw: Vec<Option<f64>>,
    pct: Vec<Option<f64>>,
}

fn round(v: f64, decimals: i32) -> f64 {
    let k = 10f64.powi(decimals);
    (v * k).round() / k
}

fn curve(signals: &Signals, signal: Signal, seconds: Range<usize>) -> Curve {
    let at: Vec<Option<(f32, f64)>> = seconds.map(|s| signals.at_second(signal, s)).collect();
    Curve {
        raw: at.iter().map(|v| v.map(|(raw, _)| round(f64::from(raw), 3))).collect(),
        pct: at.iter().map(|v| v.map(|(_, pct)| round(pct, 1))).collect(),
    }
}

/// The per-second curves of seconds `from` to `to` of a recording, raw and as the percentile of
/// each second's 10-s bin. Missing caches are made first, as `context` does.
pub fn scores(env: &Env, recording: &str, from: f64, to: f64, threads: Option<usize>) -> CliResult<Scored> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "score")?;
    let duration = media::duration_s(&detail);
    if from.is_nan() || to.is_nan() || from >= to {
        return Err(CliError::Usage(format!("--from {from} must be before --to {to}")));
    }
    if from < 0.0 || to > duration {
        return Err(CliError::Usage(format!(
            "--from {from} --to {to} must be inside the recording: 0 to {duration} seconds from its start"
        )));
    }
    let seconds = from.floor() as usize..to.ceil() as usize;
    if seconds.len() > MAX_SECONDS {
        return Err(CliError::Usage(format!(
            "--from {from} --to {to} covers {} seconds; at most {MAX_SECONDS}",
            seconds.len()
        )));
    }
    let work = Work::new(env, &settings, detail, threads)?;
    let (signals, _) = work.signals()?;
    let signals = Signal::ALL.iter().map(|&s| (s.name(), curve(&signals, s, seconds.clone()))).collect();
    Ok(Scored { recording: work.detail.summary.id.clone(), from_s: from, to_s: to, hz: 1, signals })
}
