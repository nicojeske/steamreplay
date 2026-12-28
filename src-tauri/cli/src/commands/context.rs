use std::path::PathBuf;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::context::{self, Recording};
use steamreplay_core::highlights;
use steamreplay_core::media;
use steamreplay_core::speakers;

use super::{Work, ensure_chunks, find_detail, threads_or_default};
use crate::{CliError, CliResult, Env};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Written {
    recording: String,
    duration_s: f64,
    /// Where the pages' time 0 is in the recording, whose oldest footage may be trimmed while they are
    /// read: `--offset` of `suggest`, `frames` and `scores`.
    offset_s: f64,
    overview: PathBuf,
    pages: Vec<WrittenPage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WrittenPage {
    page: usize,
    from_s: f64,
    to_s: f64,
    path: PathBuf,
    lines: usize,
}

/// Writes the recording's context pages (or only page `page`) and lists them. The waveform, sounds
/// and transcript caches are made first when missing, as `analyze` does.
pub fn context(env: &Env, recording: &str, page: Option<usize>, threads: Option<usize>) -> CliResult<Written> {
    let threads = threads_or_default(threads)?;
    let settings = Settings::read(&env.data_dir)?;
    let detail = find_detail(env, &settings, recording)?;
    ensure_chunks(&detail, "read")?;
    let duration_s = media::duration_s(&detail);
    let count = context::page_ranges(duration_s).len();
    if let Some(n) = page
        && !(1..=count).contains(&n)
    {
        return Err(CliError::Usage(format!("--page {n} is not a page of this recording (1 to {count})")));
    }
    let highlights::HighlightsFile { records, gags, .. } =
        highlights::load(&env.data_dir, &detail.summary.id, detail.summary.offset_s)?;
    let work = Work::new(env, &settings, detail, threads)?;
    let (signals, transcript) = work.signals()?;
    let events = signals.events();
    // Cached guesses only: `context` never calls Fireshare.
    let guesses = speakers::load(
        &speakers::cache_for(&env.cache_root, &work.detail.summary.id, &work.detail.chunks),
        &transcript,
    );
    let summary = &work.detail.summary;
    let rec = Recording {
        id: &summary.id,
        game: &summary.game_name,
        app_id: &summary.app_id,
        started_at: &summary.started_at,
        duration_s,
        words: transcript.segments.iter().flat_map(|s| &s.words).collect(),
        records: &records,
        gags: &gags,
        events: &events,
        guesses: guesses.as_ref(),
    };
    let dir = context::dir(&env.cache_root.join(app::CONTEXT_DIR), &summary.id);
    context::remove_stale_pages(&dir, count);
    let overview = context::write_overview(&dir, &context::overview(&rec, &signals))?;
    let mut pages = Vec::new();
    for p in context::pages(&rec).into_iter().filter(|p| page.is_none_or(|n| n == p.number)) {
        let path = context::write_page(&dir, &p)?;
        pages.push(WrittenPage { page: p.number, from_s: p.from_s, to_s: p.to_s, path, lines: p.lines });
    }
    Ok(Written { recording: summary.id.clone(), duration_s, offset_s: summary.offset_s, overview, pages })
}
