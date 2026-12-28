//! Context pages: a recording written out as text for Claude to read in time order. This module
//! is the one place the page format is defined; the gather skill's instructions describe it.
//!
//! # Format
//!
//! A recording is cut into pages of [`PAGE_S`] from 0; a remainder under [`MIN_LAST_PAGE_S`]
//! joins the previous page. Each page is UTF-8 text with `\n` line endings:
//!
//! - a header: recording id, game, `page n of N` and the page's range;
//! - the legend ([`LEGEND`]): how the lines below read;
//! - then one line per entry, in time order, each starting with a time stamp in brackets
//!   (see [`format_time`]):
//!   - transcript lines `[12:34] what was said`: words grouped by their start times, a new line
//!     at a pause over [`LINE_PAUSE_S`] or once the line spans [`LINE_SPAN_S`]. With a name,
//!     `[12:34] Nico: what was said`: who speaks. In a recording with separate Tracks the lines of
//!     the Mic Track carry the "You are" Person or [`RECORDER`], and the Tracks are grouped each on
//!     its own, so two people who talk at once have a line each; any other name is a Speaker guess;
//!   - marked lines `[12:34] ~…`: anything that is not speech. The mark is [`MARK`], which no
//!     transcript line starts with. Records read `[12:30–12:55] ~record h3 kept fail "title"`,
//!     with the record's range as the time stamp; a record of several segments lists each, as
//!     `[12:30–12:55 + 13:10–13:30]`, and sits where its first segment starts. Event lines (see [`crate::signals`]):
//!     - `[12:35] ~laugh p99.7 (0.290) 20s`, also `~shout` and `~crash`: a stretch of the
//!       recording's top 1 % of 10-s bins (and the recording's highest bin, which is all a
//!       recording under 100 bins can have) at its peak second, with the percentile (cut to one
//!       decimal), the peak's raw probability and the stretch's length;
//!     - `[12:35] ~loud p99.4 +14 dB 10s`: the same rule for loudness (the short-term level over
//!       the rolling 30-s baseline), with the peak's excess in dB in place of the raw probability;
//!       only stretches reaching [`crate::signals::LOUD_FLOOR_DB`] count;
//!     - `[12:31] ~marker usermarker "title"`, `~marker achievement "<achievement name>"`: a Steam
//!       marker (no title: no quotes);
//!     - `[12:50] ~no speech 34s`: a speech gap, measured from one word's start to the next;
//!     - `[13:10] ~no footage 1:20`: missing footage.
//!
//!     Lengths read `34s` under a minute and like a time stamp from a minute on.
//!
//!   At the same second a marked line comes before a transcript line.
//!
//! A line belongs to the page its time falls in (a record: its start).
//!
//! # Overview
//!
//! Beside the pages, [`overview`] writes `overview.txt` (UTF-8, `\n` line endings), the map of the
//! whole recording, in this order:
//!
//! - a header: `Recording <id>`, `Game: …`, `Steam app id: …`, `Started: <local ISO time of
//!   second 0>`, `Length: <time>`, `Pages: N (1: from–to, …)` and `Records: n suggested, n kept,
//!   n ignored`;
//! - the legend ([`OVERVIEW_LEGEND`]);
//! - every record of the recording, as a record line on the pages;
//! - one row per minute from 0, `12:00  laugh 000300  shout 000000  crash 010000  loud 000100
//!   talk 568743  M G R`: the minute's start as a time stamp, then per signal one digit per
//!   [`BIN_S`] bin, `min(9, floor(percentile / 10))` (so 9 is the recording's top 10 %), `-` for
//!   a bin in missing footage; a last, partial minute has fewer digits. Then the flags, in this
//!   order, only those that apply: `M` a marker falls in the minute, `G` a speech gap of
//!   [`crate::signals::SPEECH_GAP_S`] or more starts in it, `R` a record starts in it.

use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::highlights::{Gag, HighlightRecord, Kind, Status};
use crate::signals::{BIN_S, Event, Signal, Signals};
use crate::speakers::{RECORDER, Speakers};
use crate::steam::recordings::file_stem;
use crate::transcript::{SpokenTrack, Transcript, Word};

/// A page's length in seconds.
pub const PAGE_S: f64 = 30.0 * 60.0;
/// A last page shorter than this joins the page before it.
pub const MIN_LAST_PAGE_S: f64 = 5.0 * 60.0;
/// A pause from one word's start to the next over this starts a new transcript line.
pub const LINE_PAUSE_S: f64 = 2.0;
/// A transcript line that already spans this long ends before the next word. Lively talk has no
/// pause to split on, and a line shows only its start time: short lines let the reader place a
/// punchline to within a few seconds and cut a highlight tight around it.
pub const LINE_SPAN_S: f64 = 10.0;
/// Bumped whenever [`line_groups`] groups the same words differently: Speaker guesses cached for
/// lines of another grouping no longer match the pages' lines.
pub const LINE_GROUPING_VERSION: u32 = 1;
/// What a marked (non-transcript) line starts with after its time stamp.
pub const MARK: char = '~';

/// The legend under each page's header, one entry per line. Kinds of marked lines add an entry.
pub const LEGEND: &[&str] = &[
    "Legend:",
    "- [m:ss] or [h:mm:ss]: seconds from the recording's start, on every line.",
    "- [time] text: what was said (machine transcript); a line starts after a pause over 2 s and spans at most 10 s.",
    "- [time] ~...: not speech; something that happens at that time.",
    "- [start–end] ~record <id> <status> <kind> \"title\": an existing record (suggested, kept or ignored); don't suggest it again. A record of several segments reads [start–end + start–end]. A range that reads trimmed lies in footage that is gone.",
    "- [first start–last end] ~gag <id> \"title\" members <record ids>: a running gag of this recording, a recurring joke its member records belong to, on the page where its first member starts. Members of earlier runs are on record lines.",
    "- [time] ~laugh|~shout|~crash p99.7 (0.290) 20s: that sound is in this recording's top 1 % of 10-s stretches, or is its highest one in a short recording (the percentile is relative to this recording only); in brackets the audio model's raw probability at the peak (0 to 1, small on game audio); then how long the top stretch lasts. The time is its peak.",
    "- [time] ~loud p99.4 +14 dB 10s: loudness by the same rule as ~laugh: in this recording's top 1 % of 10-s stretches (or its highest one in a short recording) and at least 10 dB louder than the half minute around it; then the peak's excess in dB and how long the top stretch lasts. The time is its peak.",
    "- [time] ~marker <type> \"title\": a Steam marker (usermarker: someone pressed the bookmark key; achievement: the achievement's name).",
    "- [time] ~no speech 34s: nobody starts a word for that long.",
    "- [time] ~no footage 1:20: the recording is missing here; nothing to find inside.",
];

/// Added to the legend of pages when at least one line is named by a Speaker guess.
pub const GUESS_LEGEND: &str = "- [time] Name: text: Names before a line's text (Nico: …) are voice guesses from Fireshare; they can be wrong and are often missing.";

/// Added to the legend of the pages of a recording whose Mic Track has lines.
fn mic_legend(name: &str) -> String {
    let who =
        if name == RECORDER { "the person who recorded this, whose name isn't known" } else { "who recorded this" };
    format!(
        "- [time] {name}: text: {name} is {who}. These lines come from their own microphone, so they are certain, not guessed. Everyone else is on the voice chat's lines."
    )
}

/// The legend under the overview's header, one entry per line.
pub const OVERVIEW_LEGEND: &[&str] = &[
    "Legend:",
    "- Times are seconds from the recording's start: m:ss, or h:mm:ss from an hour on.",
    "- Records: every existing record of this recording (suggested, kept or ignored); don't suggest them again. A range that reads trimmed lies in footage that is gone.",
    "- ~gag lines: the recording's running gags, with their member record ids.",
    "- One row per minute. Per signal one digit per 10-s stretch: its percentile band within this recording, 0 (lowest) to 9 (top 10 %); - is missing footage. A last minute may be shorter.",
    "- Signals: laugh, shout, crash (audio model), loud (louder than the minute around it), talk (words said).",
    "- Flags: M a Steam marker, G a speech gap of 30 s or more starts, R a record starts in that minute.",
    "- The pages have the transcript and the events in detail.",
];

/// A recording as the pages show it.
pub struct Recording<'a> {
    pub id: &'a str,
    pub game: &'a str,
    /// The Steam app id.
    pub app_id: &'a str,
    /// Local ISO 8601 time of the recording's second 0.
    pub started_at: &'a str,
    pub duration_s: f64,
    pub transcript: &'a Transcript,
    /// The recording's records, every status.
    pub records: &'a [HighlightRecord],
    /// The recording's running gags.
    pub gags: &'a [Gag],
    /// The recording's events, in any order.
    pub events: &'a [Event],
    /// Who speaks, as far as it is known: such a line reads `[12:34] Name: text`.
    pub speakers: Speakers<'a>,
}

/// One page's range and text. `number` counts from 1.
#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    pub number: usize,
    pub from_s: f64,
    pub to_s: f64,
    pub text: String,
    /// The timed lines on the page (header and legend not counted).
    pub lines: usize,
}

/// The pages' ranges for a recording of `duration_s`: [`PAGE_S`] stretches from 0, a remainder
/// under [`MIN_LAST_PAGE_S`] joined to the previous page. Always at least one page.
pub fn page_ranges(duration_s: f64) -> Vec<(f64, f64)> {
    let full = (duration_s / PAGE_S).floor() as usize;
    let rest = duration_s - full as f64 * PAGE_S;
    let count = if full == 0 || rest >= MIN_LAST_PAGE_S { full + 1 } else { full };
    (0..count)
        .map(|i| {
            let from = i as f64 * PAGE_S;
            let to = if i + 1 == count { duration_s } else { from + PAGE_S };
            (from, to)
        })
        .collect()
}

/// `m:ss` under an hour, `h:mm:ss` from an hour on; whole seconds, cut down.
pub fn format_time(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    let (h, m, s) = (s / 3600, s / 60 % 60, s % 60);
    if h == 0 { format!("{m}:{s:02}") } else { format!("{h}:{m:02}:{s:02}") }
}

/// A range as `start–end`; one whose footage is all gone reads `trimmed`.
pub fn format_range(start_s: f64, end_s: f64) -> String {
    if end_s <= 0.0 { "trimmed".to_owned() } else { format!("{}–{}", format_time(start_s), format_time(end_s)) }
}

/// The inverse of [`format_time`]: seconds (`754`, `754.5`), `m:ss` (minutes may pass 59) or
/// `h:mm:ss`, with an optional fraction on the seconds. Spaces around the value are ignored.
/// Rejects empty input, negative values, more than three parts, and seconds or `mm` of 60 or more.
pub fn parse_time(text: &str) -> Result<f64, String> {
    let bad = |why: &str| format!("not a time: {text:?} ({why}); use seconds, m:ss or h:mm:ss");
    // Digits only, with one optional dot when `fraction`.
    let field = |p: &str, fraction: bool| -> Result<f64, String> {
        let dots = p.bytes().filter(|&b| b == b'.').count();
        let valid = p.bytes().any(|b| b.is_ascii_digit())
            && p.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && dots <= usize::from(fraction);
        if !valid {
            return Err(bad("each part is a plain non-negative number"));
        }
        p.parse::<f64>().map_err(|_| bad("not a number"))
    };
    let below_60 = |v: f64, what: &str| if v < 60.0 { Ok(v) } else { Err(bad(&format!("{what} must be under 60"))) };
    let parts: Vec<&str> = text.trim().split(':').collect();
    match parts.as_slice() {
        [secs] => field(secs, true),
        [m, s] => Ok(field(m, false)? * 60.0 + below_60(field(s, true)?, "seconds")?),
        [h, m, s] => Ok(field(h, false)? * 3600.0
            + below_60(field(m, false)?, "minutes")? * 60.0
            + below_60(field(s, true)?, "seconds")?),
        _ => Err(bad("more than three parts")),
    }
}

/// Every page of `rec`, in order.
pub fn pages(rec: &Recording) -> Vec<Page> {
    let ranges = page_ranges(rec.duration_s);
    let lines = lines(rec);
    let total = ranges.len();
    let mut pages: Vec<Page> = ranges
        .iter()
        .enumerate()
        .map(|(i, &(from_s, to_s))| Page {
            number: i + 1,
            from_s,
            to_s,
            text: header(rec, i + 1, total, from_s, to_s),
            lines: 0,
        })
        .collect();
    for line in lines {
        let i = ranges.iter().rposition(|&(from, _)| line.at_s >= from).unwrap_or(0);
        let page = &mut pages[i];
        page.text.push_str(&line.text);
        page.text.push('\n');
        page.lines += 1;
    }
    pages
}

/// The overview's text: header, legend, records and one row per minute (see the module docs).
pub fn overview(rec: &Recording, signals: &Signals) -> String {
    let ranges = page_ranges(rec.duration_s);
    let pages: Vec<String> = ranges
        .iter()
        .enumerate()
        .map(|(i, &(from, to))| format!("{}: {}–{}", i + 1, format_time(from), format_time(to)))
        .collect();
    let count = |status| rec.records.iter().filter(|r| r.status == status).count();
    let mut text = format!(
        "Recording {}\nGame: {}\nSteam app id: {}\nStarted: {}\nLength: {}\nPages: {} ({})\nRecords: {} suggested, {} kept, {} ignored\n\n",
        rec.id,
        one_line(rec.game),
        rec.app_id,
        rec.started_at,
        format_time(rec.duration_s),
        ranges.len(),
        pages.join(", "),
        count(Status::Suggested),
        count(Status::Kept),
        count(Status::Ignored),
    );
    for entry in OVERVIEW_LEGEND {
        text.push_str(entry);
        text.push('\n');
    }
    text.push('\n');
    let mut records: Vec<Line> = rec.records.iter().map(record_line).chain(gag_lines(rec)).collect();
    records.sort_by(|a, b| a.at_s.total_cmp(&b.at_s));
    for line in &records {
        text.push_str(&line.text);
        text.push('\n');
    }
    if !records.is_empty() {
        text.push('\n');
    }
    let minutes = (rec.duration_s / 60.0).ceil() as usize;
    let minute_of = |s: f64| (s.max(0.0) / 60.0) as usize;
    // Per minute: a marker, a speech gap, a record.
    let mut flags = vec![[false; 3]; minutes];
    for e in rec.events {
        let flag = match e {
            Event::Marker { .. } => 0,
            Event::NoSpeech { .. } => 1,
            _ => continue,
        };
        if let Some(f) = flags.get_mut(minute_of(e.at_s())) {
            f[flag] = true;
        }
    }
    for r in rec.records.iter().filter(|r| r.end_s() > 0.0) {
        if let Some(f) = flags.get_mut(minute_of(r.start_s())) {
            f[2] = true;
        }
    }
    let per_minute = 60 / BIN_S;
    for (minute, f) in flags.iter().enumerate() {
        text.push_str(&format_time(minute as f64 * 60.0));
        for signal in Signal::ALL {
            let bins = minute * per_minute..((minute + 1) * per_minute).min(signals.bin_count());
            let digits: String = bins
                .map(|bin| match signals.percentile(signal, bin) {
                    Some(p) => char::from_digit(((p / 10.0).floor() as u32).min(9), 10).expect("a digit"),
                    None => '-',
                })
                .collect();
            text.push_str(&format!("  {} {digits}", signal.name()));
        }
        let set: Vec<&str> = ["M", "G", "R"].into_iter().zip(f).filter(|&(_, &on)| on).map(|(n, _)| n).collect();
        if !set.is_empty() {
            text.push_str("  ");
            text.push_str(&set.join(" "));
        }
        text.push('\n');
    }
    text
}

/// A timed line of a page.
struct Line {
    at_s: f64,
    /// Marked lines sort before transcript lines of the same second.
    marked: bool,
    text: String,
}

fn header(rec: &Recording, number: usize, total: usize, from_s: f64, to_s: f64) -> String {
    let mut text = format!(
        "Recording {}\nGame: {}\nPage {number} of {total}: {}–{}\n\n",
        rec.id,
        one_line(rec.game),
        format_time(from_s),
        format_time(to_s)
    );
    for entry in LEGEND {
        text.push_str(entry);
        text.push('\n');
    }
    if rec.transcript.segments.iter().any(|s| s.track == Some(SpokenTrack::Mic)) {
        text.push_str(&mic_legend(&one_line(rec.speakers.recorder())));
        text.push('\n');
    }
    if rec.speakers.guesses.is_some_and(|g| g.named() > 0) {
        text.push_str(GUESS_LEGEND);
        text.push('\n');
    }
    text.push('\n');
    text
}

/// All of the recording's timed lines, in page order.
fn lines(rec: &Recording) -> Vec<Line> {
    let mut lines = transcript_lines(rec.transcript, &rec.speakers);
    // A record wholly in trimmed footage is on no page, only in the overview.
    lines.extend(rec.records.iter().filter(|r| r.end_s() > 0.0).map(record_line));
    lines.extend(gag_lines(rec));
    lines.extend(rec.events.iter().map(event_line));
    lines.sort_by(|a, b| (a.at_s.floor(), !a.marked).partial_cmp(&(b.at_s.floor(), !b.marked)).expect("finite times"));
    lines
}

/// The transcript's lines: `words` (in any order) sorted by start and grouped, a new line after a
/// pause over [`LINE_PAUSE_S`] from one word's start to the next or once the line spans
/// [`LINE_SPAN_S`]. Every line has at least one word. The pages and the Speaker guesses
/// ([`crate::speakers`]) both group with this, so a guess belongs to exactly one page line.
pub fn line_groups<'a>(words: &[&'a Word]) -> Vec<Vec<&'a Word>> {
    let mut words = words.to_vec();
    words.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
    let mut groups: Vec<Vec<&Word>> = Vec::new();
    for w in words {
        match groups.last_mut() {
            Some(g)
                if w.start_s - g.last().expect("non-empty").start_s <= LINE_PAUSE_S
                    && w.start_s - g[0].start_s < LINE_SPAN_S =>
            {
                g.push(w);
            }
            _ => groups.push(vec![w]),
        }
    }
    groups
}

/// The lines of `transcript`: [`line_groups`] of each of its Tracks, or of all its words without Tracks.
pub fn spoken_lines(transcript: &Transcript) -> Vec<(Option<SpokenTrack>, Vec<&Word>)> {
    [None, Some(SpokenTrack::Mic), Some(SpokenTrack::Voice)]
        .into_iter()
        .flat_map(|track| {
            let segments = transcript.segments.iter().filter(|s| s.track == track);
            let words: Vec<&Word> = segments.flat_map(|s| &s.words).collect();
            line_groups(&words).into_iter().map(move |line| (track, line))
        })
        .collect()
}

fn transcript_lines(transcript: &Transcript, speakers: &Speakers) -> Vec<Line> {
    let mut spoken = spoken_lines(transcript);
    spoken.sort_by(|(_, a), (_, b)| a[0].start_s.total_cmp(&b[0].start_s));
    spoken
        .into_iter()
        .map(|(track, g)| {
            let text = one_line(&g.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "));
            // A transcript line never starts with the mark.
            let text = text.trim_start_matches(MARK).trim_start();
            let name = speakers.name(track, g[0].start_s).map(|name| format!("{}: ", one_line(name)));
            let name = name.as_deref().unwrap_or("");
            Line { at_s: g[0].start_s, marked: false, text: format!("[{}] {name}{text}", format_time(g[0].start_s)) }
        })
        .collect()
}

fn record_line(r: &HighlightRecord) -> Line {
    let times: Vec<String> = r.segments.iter().map(|s| format_range(s.start_s, s.end_s)).collect();
    let text = format!(
        "[{}] {MARK}record {} {} {} \"{}\"",
        times.join(" + "),
        r.id,
        status_name(r.status),
        kind_name(r.kind),
        one_line(&r.title)
    );
    Line { at_s: r.start_s(), marked: true, text }
}

/// A line per running gag: from its first member's start to its last member's end, at its first
/// member. Members that are no record of the recording are left out, and a gag without any too.
fn gag_lines<'a>(rec: &'a Recording) -> impl Iterator<Item = Line> + 'a {
    rec.gags.iter().filter_map(|g| {
        let members: Vec<&HighlightRecord> =
            g.members.iter().filter_map(|id| rec.records.iter().find(|r| &r.id == id)).collect();
        let start_s = members.iter().map(|r| r.start_s()).min_by(f64::total_cmp)?;
        let end_s = members.iter().map(|r| r.end_s()).max_by(f64::total_cmp)?;
        let mut ordered = members;
        ordered.sort_by(|a, b| a.start_s().total_cmp(&b.start_s()));
        let ids: Vec<&str> = ordered.iter().map(|r| r.id.as_str()).collect();
        let text = format!(
            "[{}] {MARK}gag {} \"{}\" members {}",
            format_range(start_s, end_s),
            g.id,
            one_line(&g.title),
            ids.join(" ")
        );
        Some(Line { at_s: start_s, marked: true, text })
    })
}

fn event_line(e: &Event) -> Line {
    let what = match e {
        Event::Top { signal, pct, raw, len_s, .. } => {
            let pct = (pct * 10.0).floor() / 10.0;
            let value = if *signal == Signal::Loud { format!("+{raw:.0} dB") } else { format!("({raw:.3})") };
            format!("{} p{pct:.1} {value} {}", signal.name(), format_len(*len_s))
        }
        Event::Marker { kind, title, .. } if title.is_empty() => format!("marker {}", one_line(kind)),
        Event::Marker { kind, title, .. } => format!("marker {} \"{}\"", one_line(kind), one_line(title)),
        Event::NoSpeech { len_s, .. } => format!("no speech {}", format_len(*len_s)),
        Event::NoFootage { len_s, .. } => format!("no footage {}", format_len(*len_s)),
    };
    Line { at_s: e.at_s(), marked: true, text: format!("[{}] {MARK}{what}", format_time(e.at_s())) }
}

/// `text` with each line break (`\n`, `\r`) replaced by a space, so a line stays one line.
fn one_line(text: &str) -> String {
    text.replace(['\n', '\r'], " ")
}

/// A length: `34s` under a minute, like [`format_time`] from a minute on.
pub fn format_len(seconds: f64) -> String {
    let s = seconds.round();
    if s < 60.0 { format!("{s:.0}s") } else { format_time(s) }
}

fn status_name(s: Status) -> &'static str {
    match s {
        Status::Suggested => "suggested",
        Status::Kept => "kept",
        Status::Ignored => "ignored",
    }
}

fn kind_name(k: Kind) -> &'static str {
    match k {
        Kind::Funny => "funny",
        Kind::Hype => "hype",
        Kind::Fail => "fail",
        Kind::Story => "story",
        Kind::Other => "other",
    }
}

/// The folder of recording `id`'s pages under the `context` cache folder.
pub fn dir(context_dir: &Path, id: &str) -> PathBuf {
    context_dir.join(file_stem(id))
}

/// Page `number`'s file in a recording's pages folder: `page-01.txt`, …
pub fn page_path(dir: &Path, number: usize) -> PathBuf {
    dir.join(format!("page-{number:02}.txt"))
}

/// The overview's file in a recording's pages folder.
pub fn overview_path(dir: &Path) -> PathBuf {
    dir.join("overview.txt")
}

/// Writes `page` into `dir` through a temp file and a rename. Returns its path.
pub fn write_page(dir: &Path, page: &Page) -> AppResult<PathBuf> {
    write_text(dir, &page_path(dir, page.number), &page.text)
}

/// Writes the overview `text` into `dir` through a temp file and a rename. Returns its path.
pub fn write_overview(dir: &Path, text: &str) -> AppResult<PathBuf> {
    write_text(dir, &overview_path(dir), text)
}

fn write_text(dir: &Path, path: &Path, text: &str) -> AppResult<PathBuf> {
    std::fs::create_dir_all(dir).map_err(|e| AppError::io(dir.display(), e))?;
    let tmp = path.with_extension("tmp");
    let result = std::fs::write(&tmp, text).and_then(|()| std::fs::rename(&tmp, path));
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::io(path.display(), e));
    }
    Ok(path.to_owned())
}

/// Removes page files numbered beyond `count` (left from an earlier, longer layout) and leftover temp files.
pub fn remove_stale_pages(dir: &Path, count: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let stale = match name.strip_prefix("page-") {
            Some(rest) => match rest.strip_suffix(".txt") {
                Some(n) => n.parse::<usize>().is_ok_and(|n| n == 0 || n > count),
                None => rest.ends_with(".tmp"),
            },
            None => name == "overview.tmp",
        };
        if stale && let Err(e) = std::fs::remove_file(entry.path()) {
            log::warn!("removing stale context page {name}: {e}");
        }
    }
}
