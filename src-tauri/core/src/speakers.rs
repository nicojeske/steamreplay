//! Speaker guesses: who speaks in each line of a Recording transcript, as Fireshare's Voice
//! Profiles guess it (ADR-0006). The voice fingerprints stay on the server: SteamReplay sends
//! short excerpts of the recording's audio and gets back a Person, or none, per excerpt.
//!
//! - **Excerpts** are the Context-page lines ([`context::line_groups`]), each from its first
//!   word's start to its last word's end. A line spanning under [`MIN_LINE_S`] is not sent, and
//!   none of the Mic Track: whose microphone that is, "You are" says ([`Speakers`]). The excerpts of
//!   the Voice Track's lines are cut from that Track.
//! - **Batches**: excerpts in time order, at most [`BATCH_SPEECH_S`] of them per request, one
//!   16 kHz mono WAV of the joined excerpts per batch (see [`lookup`]).
//! - **Cache**: one JSON file per recording in the `speakers` cache folder, keyed like the
//!   transcript. It names the transcript it was made from (pipeline version, model and a digest
//!   of its words) and the line grouping's version; another transcript or grouping makes it
//!   invalid. It is written only when every batch was answered.
//! - **Skips**: when Fireshare isn't connected or doesn't answer, [`fetch`] returns a [`Skip`]
//!   and writes nothing, so the next fetch tries again.

mod lookup;

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub use crate::app::Connection;
use crate::app::You;
use crate::context;
use crate::error::{AppError, AppResult};
use crate::media::audio::{self, Block};
use crate::media::listen::Listen;
use crate::media::{self, ffmpeg, pyramid};
use crate::steam::recordings::{ChunkInventory, ReadAt, SessionDetail};
use crate::transcript::{self, SpokenTrack, Transcript};

/// A line spanning less than this, from its first word's start to its last word's end, is not
/// sent and gets no guess: too little voice to match.
pub const MIN_LINE_S: f64 = 1.5;
/// The most speech (excerpt lengths added up) one request carries. Fireshare answers within its
/// 120-s request timeout for this much and refuses much more.
pub const BATCH_SPEECH_S: f64 = 180.0;
/// How long one request may take, sending and answering, before the step is skipped.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(150);
/// The excerpts' sample rate.
const RATE: u32 = 16_000;
/// Real audio kept around each excerpt in the WAV: the server pads each excerpt by 0.1 s, which
/// then reads the recording, not the neighbouring excerpt.
const PAD_S: f64 = 0.1;
/// Version of the cache file's layout.
const CACHE_VERSION: u32 = 1;

/// The Person Fireshare's Voice Profiles match best to a line, from the 0.35 cutoff up. The name
/// is the Person's name at fetch time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub person_id: i64,
    /// The Person's tag on Fireshare (what an upload names).
    pub tag_id: i64,
    pub name: String,
    /// Cosine similarity to the Person's Voice Profile.
    pub score: f64,
}

/// One line that was sent: its range (first word's start to last word's end, as on the pages)
/// and its Speaker guess, if any.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuessedLine {
    pub start_s: f64,
    pub end_s: f64,
    pub guess: Option<Person>,
}

/// A recording's Speaker guesses: every line that was sent, in time order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Guesses {
    pub lines: Vec<GuessedLine>,
}

impl Guesses {
    /// Lines that have a guess.
    pub fn named(&self) -> usize {
        self.lines.iter().filter(|l| l.guess.is_some()).count()
    }

    /// The guess of the line starting at `start_s`: the start of its first word, as
    /// [`context::line_groups`] gives it. `None` for a line that wasn't sent or has no guess.
    pub fn at(&self, start_s: f64) -> Option<&Person> {
        self.lines.iter().find(|l| l.start_s == start_s).and_then(|l| l.guess.as_ref())
    }
}

/// What the lines of the Mic Track are labelled while "You are" isn't set.
pub const RECORDER: &str = "Recorder";

/// Who speaks in the lines of a Recording transcript, as far as it is known.
#[derive(Debug, Clone, Copy, Default)]
pub struct Speakers<'a> {
    /// The "You are" Person: whose microphone the Mic Track is.
    pub you: Option<&'a You>,
    /// The cached Speaker guesses, if any.
    pub guesses: Option<&'a Guesses>,
}

impl<'a> Speakers<'a> {
    /// What the lines of the Mic Track are labelled.
    pub fn recorder(&self) -> &'a str {
        self.you.map_or(RECORDER, |y| &y.name)
    }

    /// Who speaks in the line of `track` starting at `start_s`; `None` when nobody was guessed.
    pub fn name(&self, track: Option<SpokenTrack>, start_s: f64) -> Option<&'a str> {
        match track {
            Some(SpokenTrack::Mic) => Some(self.recorder()),
            _ => self.guess(track, start_s).map(|p| p.name.as_str()),
        }
    }

    /// The Speaker guess of a line that isn't the Mic's. One that says "You are" on the Voice Track is
    /// wrong, as nobody hears themselves in the voice chat, and doesn't count.
    fn guess(&self, track: Option<SpokenTrack>, start_s: f64) -> Option<&'a Person> {
        let guess = self.guesses?.at(start_s)?;
        let is_you = |y: &You| y.name == guess.name || i64::from(y.person_id) == guess.person_id;
        (track.is_none() || !self.you.is_some_and(is_you)).then_some(guess)
    }
}

/// Someone who speaks in a range of a recording.
#[derive(Debug, Clone, PartialEq)]
pub struct Heard {
    /// The Person's tag on Fireshare; `None` for the "You are" Person, whose tag has the same name.
    pub tag_id: Option<i64>,
    pub name: String,
}

/// Why no Speaker guesses were fetched. Nothing is cached then, so the next fetch tries again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Skip {
    /// No Fireshare URL or API token in the settings.
    NotConnected,
    /// A network error or a timeout.
    Unreachable(String),
    /// 401 or 403: the API token was refused.
    Rejected,
    /// 404 or 405: a Fireshare without the lookup route.
    NoRoute,
    /// 503: Fireshare has no voice model.
    Unavailable,
    /// Any other answer.
    ServerError(String),
}

impl Skip {
    /// The reason's name in the CLI's output.
    pub fn reason(&self) -> &'static str {
        match self {
            Self::NotConnected => "notConnected",
            Self::Unreachable(_) => "unreachable",
            Self::Rejected => "rejected",
            Self::NoRoute => "noRoute",
            Self::Unavailable => "unavailable",
            Self::ServerError(_) => "serverError",
        }
    }

    /// What happened, for people.
    pub fn message(&self) -> String {
        match self {
            Self::NotConnected => "Fireshare is not connected. Connect it in the app's settings.".into(),
            Self::Unreachable(e) => format!("Fireshare did not answer: {e}"),
            Self::Rejected => "Fireshare rejected the API token. Reconnect Fireshare in the app's settings.".into(),
            Self::NoRoute => "This Fireshare has no Speaker lookup. Is it up to date?".into(),
            Self::Unavailable => "Fireshare can't match voices right now (no voice model installed).".into(),
            Self::ServerError(e) => format!("Fireshare failed: {e}"),
        }
    }
}

/// A line to send: its range in the recording.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Excerpt {
    start_s: f64,
    end_s: f64,
}

/// The transcript's lines with enough voice in them, each Track's in time order: every Context-page
/// line spanning at least [`MIN_LINE_S`].
fn long_lines(t: &Transcript) -> impl Iterator<Item = (Option<SpokenTrack>, Excerpt)> {
    context::spoken_lines(t)
        .into_iter()
        .map(|(track, g)| {
            let end_s = g.iter().map(|w| w.end_s).fold(f64::MIN, f64::max);
            (track, Excerpt { start_s: g[0].start_s, end_s })
        })
        .filter(|(_, e)| e.end_s - e.start_s >= MIN_LINE_S)
}

/// The lines that are sent, in time order: the long ones that aren't the Mic's.
fn excerpts(t: &Transcript) -> Vec<Excerpt> {
    long_lines(t).filter(|(track, _)| *track != Some(SpokenTrack::Mic)).map(|(_, e)| e).collect()
}

/// `excerpts` cut into runs of at most [`BATCH_SPEECH_S`] of speech, in order.
fn batches(excerpts: &[Excerpt]) -> Vec<&[Excerpt]> {
    let mut out = Vec::new();
    let (mut from, mut speech) = (0, 0.0);
    for (i, e) in excerpts.iter().enumerate() {
        let len = e.end_s - e.start_s;
        if i > from && speech + len > BATCH_SPEECH_S {
            out.push(&excerpts[from..i]);
            (from, speech) = (i, 0.0);
        }
        speech += len;
    }
    if from < excerpts.len() {
        out.push(&excerpts[from..]);
    }
    out
}

/// The Speaker guesses cache file of recording `session_id` with `chunks`, under `cache_root`.
pub fn cache_for(cache_root: &Path, session_id: &str, chunks: &ChunkInventory) -> PathBuf {
    let (first, last) = (chunks.first, chunks.last);
    let stem = pyramid::cache_stem(session_id);
    cache_root.join(crate::app::SPEAKERS_CACHE_DIR).join(format!("{stem}-{first}-{last}.json"))
}

/// What the guesses were made from: a transcript or grouping that differs makes them invalid.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    cache_version: u32,
    pipeline_version: u32,
    model: String,
    /// SHA-1 of the transcript's words, without the Mic Track's.
    words: String,
    line_grouping: u32,
    /// The Track the lines are on, in a recording with separate Tracks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    track: Option<SpokenTrack>,
}

impl Source {
    fn of(t: &Transcript) -> Self {
        let mut sha = sha1_smol::Sha1::new();
        for w in t.segments.iter().filter(|s| s.track != Some(SpokenTrack::Mic)).flat_map(|s| &s.words) {
            sha.update(format!("{}\t{}\t{}\n", w.start_s, w.end_s, w.text).as_bytes());
        }
        Self {
            cache_version: CACHE_VERSION,
            pipeline_version: transcript::PIPELINE_VERSION,
            model: t.model.clone(),
            words: sha.digest().to_string(),
            line_grouping: context::LINE_GROUPING_VERSION,
            track: t.has_tracks().then_some(SpokenTrack::Voice),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    #[serde(flatten)]
    source: Source,
    lines: Vec<GuessedLine>,
}

/// The cached guesses for `transcript`. A missing or broken file, or one made from another
/// transcript or line grouping, gives `None` (fetch again).
pub fn load(path: &Path, transcript: &Transcript) -> Option<Guesses> {
    let data = std::fs::read(path).ok()?;
    match serde_json::from_slice::<CacheFile>(&data) {
        Ok(f) if f.source == Source::of(transcript) => Some(Guesses { lines: f.lines }),
        _ => {
            log::info!("ignoring old or unreadable Speaker guesses {}", path.display());
            None
        }
    }
}

/// The people heard in `ranges` (start and end seconds) of a recording, each once, in the order of their
/// first line: those guessed, and `you` for the Mic Track. A line counts when it overlaps a range
/// (touching an end doesn't) and is long enough for a guess. Reads the Recording transcript and Speaker
/// guesses caches under `cache_root` and never calls Fireshare: without a valid cache, nobody.
pub fn people_in(cache_root: &Path, detail: &SessionDetail, you: Option<&You>, ranges: &[(f64, f64)]) -> Vec<Heard> {
    let Some(transcript) = transcript::load_cached(cache_root, detail) else { return Vec::new() };
    let guesses_path = cache_for(cache_root, &detail.summary.id, &detail.chunks);
    let Some(guesses) = load(&guesses_path, &transcript) else { return Vec::new() };
    let speakers = Speakers { you, guesses: Some(&guesses) };
    let inside = |start_s: f64, end_s: f64| ranges.iter().any(|&(from, to)| start_s < to && end_s > from);

    let track = transcript.has_tracks().then_some(SpokenTrack::Voice);
    let guessed = guesses.lines.iter().filter(|l| inside(l.start_s, l.end_s)).filter_map(|l| {
        let person = speakers.guess(track, l.start_s)?;
        Some((l.start_s, Heard { tag_id: Some(person.tag_id), name: person.name.clone() }))
    });
    let mut heard: Vec<(f64, Heard)> = guessed.collect();
    if let Some(you) = you {
        let own =
            long_lines(&transcript).filter(|(track, e)| *track == Some(SpokenTrack::Mic) && inside(e.start_s, e.end_s));
        heard.extend(own.map(|(_, e)| (e.start_s, Heard { tag_id: None, name: you.name.clone() })));
    }
    heard.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut people: Vec<Heard> = Vec::new();
    for (_, person) in heard {
        if !people.contains(&person) {
            people.push(person);
        }
    }
    people
}

/// Caches `guesses` as made from `transcript`. Writes atomically (temp file + rename) and removes
/// stale files of the same recording. [`fetch`] calls it; tests place caches with it.
pub fn save(path: &Path, transcript: &Transcript, guesses: &Guesses) -> AppResult<()> {
    save_read_at(path, transcript, guesses, ReadAt::now())
}

fn save_read_at(path: &Path, transcript: &Transcript, guesses: &Guesses, read_at: ReadAt) -> AppResult<()> {
    let file = CacheFile { source: Source::of(transcript), lines: guesses.lines.clone() };
    let data = serde_json::to_vec(&file)
        .map_err(|e| AppError::Parse(format!("could not write Speaker guesses: {e}").into()))?;
    pyramid::write_cache(path, &data, read_at)
}

/// Asks Fireshare who speaks in each line of `transcript`, the Recording transcript of `detail`,
/// and caches the answer at `cache_path` (see [`cache_for`]) once every batch is answered.
/// Audio is decoded with the ffmpeg in `ffmpeg_dir` or the usual places. Each request may take
/// `timeout`.
///
/// Fireshare not being connected or not answering is a [`Skip`], with nothing cached; only a
/// failure on this side (ffmpeg, the cache folder) is an error.
pub async fn fetch(
    conn: Option<&Connection>,
    timeout: Duration,
    detail: &SessionDetail,
    transcript: &Transcript,
    ffmpeg_dir: Option<&Path>,
    cache_path: &Path,
    cancel: &CancellationToken,
) -> AppResult<Result<Guesses, Skip>> {
    let Some(conn) = conn else { return Ok(Err(Skip::NotConnected)) };
    let excerpts = excerpts(transcript);
    let mut guesses = Guesses::default();
    let listen = if transcript.has_tracks() { Listen::Voice } else { Listen::Mix };
    if !excerpts.is_empty() {
        let client = lookup::Client::new(conn, timeout)?;
        let paths = ffmpeg::locate(ffmpeg_dir)?;
        let job = cancel.child_token();
        let (tx, rx) = mpsc::channel::<Block>(16);
        let decode = async {
            let r = audio::stream_placed(
                &paths,
                &detail.summary.dir,
                &detail.chunks,
                media::segment_s(detail),
                listen,
                detail.chunks.first,
                RATE,
                None,
                &tx,
                &job,
            )
            .await;
            if r.is_err() {
                // Before `tx` goes: the batches must not take a failed decode for the end of the audio.
                job.cancel();
            }
            drop(tx);
            r
        };
        let ask = async {
            let r = ask_in_batches(&client, &excerpts, rx, &job).await;
            // Done or skipped: stop decoding.
            job.cancel();
            r
        };
        let (decoded, asked) = tokio::join!(decode, ask);
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        match asked {
            Ok(Ok(lines)) => guesses.lines = lines,
            Ok(Err(skip)) => return Ok(Err(skip)),
            // The decode failed first: its error says why.
            Err(AppError::Cancelled) => return Err(decoded.err().unwrap_or(AppError::Cancelled)),
            Err(e) => return Err(e),
        }
    }
    save_read_at(cache_path, transcript, &guesses, detail.read_at)?;
    Ok(Ok(guesses))
}

/// One batch's excerpts with their padded windows in samples from video time 0, filled as the
/// decoded audio passes.
struct Pending<'a> {
    excerpts: &'a [Excerpt],
    windows: Vec<Window>,
}

/// One excerpt's audio, padded: `samples` start at sample `first` from video time 0.
struct Window {
    first: i64,
    samples: Vec<f32>,
}

impl<'a> Pending<'a> {
    fn new(excerpts: &'a [Excerpt]) -> Self {
        let at = |s: f64| (s * f64::from(RATE)).round() as i64;
        let windows = excerpts
            .iter()
            .map(|e| {
                let (from, to) = (at(e.start_s - PAD_S), at(e.end_s + PAD_S));
                Window { first: from, samples: vec![0.0; (to - from).max(0) as usize] }
            })
            .collect();
        Self { excerpts, windows }
    }

    /// The sample after the batch's last window.
    fn end(&self) -> i64 {
        self.windows.iter().map(|w| w.first + w.samples.len() as i64).max().unwrap_or(0)
    }

    /// Copies `samples`, which start at sample `at`, into the windows they overlap.
    fn fill(&mut self, at: i64, samples: &[f32]) {
        let end = at + samples.len() as i64;
        for w in &mut self.windows {
            let lo = at.max(w.first);
            let hi = end.min(w.first + w.samples.len() as i64);
            if lo < hi {
                w.samples[(lo - w.first) as usize..(hi - w.first) as usize]
                    .copy_from_slice(&samples[(lo - at) as usize..(hi - at) as usize]);
            }
        }
    }
}

/// Sends each batch once the decoded audio (blocks on `rx`) has passed its last excerpt, or
/// when the audio ends. Stops at the first batch that isn't answered. `Cancelled` when `job` was
/// cancelled before every batch was sent (a failed decode, or the caller).
async fn ask_in_batches(
    client: &lookup::Client,
    excerpts: &[Excerpt],
    mut rx: mpsc::Receiver<Block>,
    job: &CancellationToken,
) -> AppResult<Result<Vec<GuessedLine>, Skip>> {
    let mut todo = batches(excerpts).into_iter().map(Pending::new).collect::<std::collections::VecDeque<_>>();
    let mut lines = Vec::with_capacity(excerpts.len());
    let mut pos = 0i64;
    while let Some(block) = rx.recv().await {
        let samples = match block {
            Block::Run(at) => {
                pos = at;
                continue;
            }
            Block::Samples(s) => s,
        };
        while let Some(batch) = todo.front_mut() {
            batch.fill(pos, &samples);
            if pos + (samples.len() as i64) < batch.end() {
                break;
            }
            let batch = todo.pop_front().expect("a batch");
            match client.identify(batch.excerpts, &batch.windows, RATE).await? {
                Ok(answered) => lines.extend(answered),
                Err(skip) => return Ok(Err(skip)),
            }
        }
        if todo.is_empty() {
            return Ok(Ok(lines));
        }
        pos += samples.len() as i64;
    }
    if job.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    // The audio ended: the rest of the excerpts get silence where there was no audio.
    for batch in todo {
        match client.identify(batch.excerpts, &batch.windows, RATE).await? {
            Ok(answered) => lines.extend(answered),
            Err(skip) => return Ok(Err(skip)),
        }
    }
    Ok(Ok(lines))
}
