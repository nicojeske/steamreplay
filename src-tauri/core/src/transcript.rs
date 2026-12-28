//! A recording's transcript: its shape, its cache and the transcriber's entry point.
//!
//! The cache is one JSON file per recording in the `transcript` cache folder, keyed by recording
//! id and chunk range like the waveform and laughter caches. Its header carries the pipeline
//! version and the model id; a file that is missing, broken or from another pipeline or model
//! counts as "compute again".
//!
//! A recording that grew or whose oldest footage went keeps what was transcribed: [`transcribe`] cuts
//! the transcript of the earlier chunk range to the footage there is and only transcribes the rest.
//!
//! A recording with separate Tracks has two such files, one of its Mic and one of its Voice Track
//! ([`Listen::for_speech`]). [`merge`] makes the Recording transcript of them each time it is read:
//! one segment per line of a Track, in time order. Who speaks is no part of a cache either, so
//! choosing another Person in "You are" needs no new transcription.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::app::TRANSCRIPT_CACHE_DIR;
use crate::asr;
use crate::context;
use crate::error::{AppError, AppResult};
use crate::media;
use crate::media::listen::Listen;
use crate::media::pyramid::{self, Earlier};
use crate::speakers::Speakers;
use crate::steam::recordings::{ReadAt, SessionDetail};

/// Bumped whenever the transcription pipeline changes what it makes from the same audio.
pub const PIPELINE_VERSION: u32 = 1;

/// A word: start and end in seconds from the recording's start, and its text. On the wire (CLI
/// output and cache) a compact `[startS, endS, text]` triple.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "(f64, f64, String)", into = "(f64, f64, String)")]
pub struct Word {
    pub start_s: f64,
    pub end_s: f64,
    pub text: String,
}

impl Word {
    pub fn new(start_s: f64, end_s: f64, text: impl Into<String>) -> Self {
        Self { start_s, end_s, text: text.into() }
    }
}

impl From<(f64, f64, String)> for Word {
    fn from((start_s, end_s, text): (f64, f64, String)) -> Self {
        Self { start_s, end_s, text }
    }
}

impl From<Word> for (f64, f64, String) {
    fn from(w: Word) -> Self {
        (w.start_s, w.end_s, w.text)
    }
}

/// The separate Track a line was said on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpokenTrack {
    /// The recorder's own microphone.
    Mic,
    /// The voice chat: everyone else.
    Voice,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start_s: f64,
    pub end_s: f64,
    pub text: String,
    pub words: Vec<Word>,
    /// `None` when the recording has no separate Tracks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<SpokenTrack>,
    /// Who speaks, once [`Transcript::name_speakers`] has filled it in; never in a cache.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
}

/// Times are seconds from the recording's start (the clock of the waveform and the highlights),
/// rounded to 0.01 s.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    /// The model id, see [`asr::model_id`].
    pub model: String,
    pub duration_s: f64,
    /// Total speech found by the VAD.
    pub speech_s: f64,
    pub segments: Vec<Segment>,
}

impl Transcript {
    pub fn word_count(&self) -> usize {
        self.segments.iter().map(|s| s.words.len()).sum()
    }

    /// The transcript with only the segments overlapping `[from_s, to_s]`.
    pub fn overlapping(&self, from_s: f64, to_s: f64) -> Self {
        let segments = self.segments.iter().filter(|s| s.start_s < to_s && s.end_s > from_s).cloned().collect();
        Self { segments, ..self.clone() }
    }

    /// Whether the lines are told apart by Track.
    pub fn has_tracks(&self) -> bool {
        self.segments.iter().any(|s| s.track.is_some())
    }

    /// Fills in who speaks in each segment of a Track. Without Tracks a segment can hold several people's
    /// lines, so it stays as it is.
    pub fn name_speakers(&mut self, speakers: &Speakers) {
        for s in self.segments.iter_mut().filter(|s| s.track.is_some()) {
            s.speaker = speakers.name(s.track, s.start_s).map(str::to_owned);
        }
    }
}

/// The transcripts of the Mic and the Voice Track as one: each cut into its Context-page lines, all in time order.
pub fn merge(mic: &Transcript, voice: &Transcript) -> Transcript {
    let mut segments = Vec::new();
    for (track, transcript) in [(SpokenTrack::Mic, mic), (SpokenTrack::Voice, voice)] {
        let words: Vec<&Word> = transcript.segments.iter().flat_map(|s| &s.words).collect();
        segments.extend(context::line_groups(&words).into_iter().map(|line| Segment {
            start_s: line[0].start_s,
            end_s: line.iter().map(|w| w.end_s).fold(f64::MIN, f64::max),
            text: line.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "),
            words: line.into_iter().cloned().collect(),
            track: Some(track),
            speaker: None,
        }));
    }
    segments.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
    Transcript { speech_s: media::round_s(mic.speech_s + voice.speech_s), segments, ..mic.clone() }
}

/// The Recording transcript, from a transcript of each sound of [`Listen::for_speech`], in that order.
pub fn of_sounds(mut transcripts: Vec<Transcript>) -> Transcript {
    match transcripts.as_slice() {
        [mic, voice] => merge(mic, voice),
        _ => transcripts.remove(0),
    }
}

/// The cache of the transcript of one sound of a recording, under `cache_root`.
pub fn cache_file(cache_root: &Path, detail: &SessionDetail, listen: Listen) -> PathBuf {
    let id = listen.cache_id(&detail.summary.id);
    cache_path(&cache_root.join(TRANSCRIPT_CACHE_DIR), &id, detail.chunks.first, detail.chunks.last)
}

/// The Recording transcript as cached under `cache_root`; `None` unless every sound of it is.
pub fn load_cached(cache_root: &Path, detail: &SessionDetail) -> Option<Transcript> {
    let sounds = Listen::for_speech(detail).iter().map(|&l| load(&cache_file(cache_root, detail, l)));
    Some(of_sounds(sounds.collect::<Option<_>>()?))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    pipeline_version: u32,
    model: String,
    transcript: Transcript,
    /// Not in files of older versions.
    #[serde(default)]
    heard: Option<SpeechSpans>,
}

/// Samples per second of [`SpeechSpans`]'s times.
const RATE: f64 = 16_000.0;

/// Where the speech of a transcript is, in samples from video time 0: what it takes to go on from there.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct SpeechSpans {
    /// All speech the VAD found, `[start, end)`.
    speech: Vec<(i64, i64)>,
    /// Where each chunk of speech starts that was recognized as one.
    chunks: Vec<i64>,
}

impl SpeechSpans {
    fn speech_s(&self) -> f64 {
        media::round_s(self.speech.iter().map(|(a, b)| b - a).sum::<i64>() as f64 / RATE)
    }
}

/// A transcript with what it takes to go on from it.
#[derive(Debug, Clone, PartialEq)]
struct Made {
    transcript: Transcript,
    heard: Option<SpeechSpans>,
}

impl Made {
    /// Cut to the `duration_s` seconds from `trimmed_s` on, which become its times from 0 on. Words that
    /// aren't wholly in there go.
    fn cut(mut self, trimmed_s: f64, duration_s: f64) -> Self {
        let t = &mut self.transcript;
        let at = |s: f64| media::round_s(s - trimmed_s);
        for s in &mut t.segments {
            let before = s.words.len();
            s.words = std::mem::take(&mut s.words)
                .into_iter()
                .map(|w| Word::new(at(w.start_s), at(w.end_s), w.text))
                .filter(|w| w.start_s >= 0.0 && w.end_s <= duration_s)
                .collect();
            (s.start_s, s.end_s) = (at(s.start_s), at(s.end_s));
            if s.words.len() < before
                && let (Some(first), Some(last)) = (s.words.first(), s.words.last())
            {
                (s.start_s, s.end_s) = (first.start_s, last.end_s);
                s.text = s.words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ");
            }
        }
        t.segments.retain(|s| !s.words.is_empty());
        t.duration_s = media::round_s(duration_s);
        if let Some(h) = &mut self.heard {
            let (from, len) = ((trimmed_s * RATE).round() as i64, (duration_s * RATE).round() as i64);
            let inside = |(a, b): &(i64, i64)| ((a - from).max(0), (b - from).min(len));
            h.speech = h.speech.iter().map(inside).filter(|(a, b)| a < b).collect();
            h.chunks = h.chunks.iter().map(|a| a - from).filter(|a| (0..len).contains(a)).collect();
            t.speech_s = h.speech_s();
        }
        self
    }

    /// Where the transcript of a longer recording has to go on, in samples: its last chunk of speech may
    /// go on in the new footage, so that one is recognized again. `None`: from the start.
    fn resume(&self) -> Option<i64> {
        let h = self.heard.as_ref()?;
        match h.chunks.last() {
            Some(&at) => Some(at),
            // Nobody spoke up to a second before its end; a word may just begin there.
            None if h.speech.is_empty() => Some((((self.transcript.duration_s - 1.0) * RATE) as i64).max(0)),
            None => None,
        }
    }

    /// The part before sample `at` of this one, then `new`.
    #[cfg(feature = "transcription")]
    fn then(mut self, at: i64, new: asr::pipeline::Found, duration_s: f64) -> Self {
        let mut heard = self.heard.take().unwrap_or_default();
        heard.speech.retain(|(a, _)| *a < at);
        heard.chunks.retain(|a| *a < at);
        // Word times are rounded to 0.01 s.
        let at_s = at as f64 / RATE - 0.006;
        self.transcript.segments.retain(|s| s.start_s < at_s);
        heard.speech.extend(new.speech);
        heard.chunks.extend(new.chunks);
        self.transcript.segments.extend(new.segments);
        self.transcript.duration_s = duration_s;
        self.transcript.speech_s = heard.speech_s();
        Self { heard: Some(heard), ..self }
    }
}

pub fn cache_path(dir: &Path, session_id: &str, first: u32, last: u32) -> PathBuf {
    dir.join(format!("{}-{first}-{last}.json", pyramid::cache_stem(session_id)))
}

/// The cached transcript; a missing, old, broken or other-model file gives `None` (run again).
pub fn load(path: &Path) -> Option<Transcript> {
    load_made(path).map(|m| m.transcript)
}

fn load_made(path: &Path) -> Option<Made> {
    let data = std::fs::read(path).ok()?;
    let file: Option<CacheFile> = serde_json::from_slice(&data).ok();
    match file {
        Some(f) if f.pipeline_version == PIPELINE_VERSION && f.model == asr::model_id() => {
            Some(Made { transcript: f.transcript, heard: f.heard })
        }
        _ => {
            log::info!("ignoring old or unreadable transcript cache {}", path.display());
            None
        }
    }
}

/// Writes atomically (temp file + rename) and removes stale files of the same recording. Of a file written
/// here a later one can keep what is left of the footage, but not go on from it: [`transcribe`] writes its own.
pub fn save(path: &Path, transcript: &Transcript) -> AppResult<()> {
    save_made(path, Made { transcript: transcript.clone(), heard: None }, ReadAt::now())
}

fn save_made(path: &Path, Made { transcript, heard }: Made, read_at: ReadAt) -> AppResult<()> {
    let file = CacheFile { pipeline_version: PIPELINE_VERSION, model: asr::model_id(), transcript, heard };
    let data = serde_json::to_vec(&file)
        .map_err(|e| AppError::Parse(format!("could not write the transcript: {e}").into()))?;
    pyramid::write_cache(path, &data, read_at)
}

/// Transcribes the speech in the recording's sound `listen` with Parakeet (see [`asr::pipeline`]), using the ffmpeg
/// in `ffmpeg_dir` or the usual places. `cancel` stops it.
///
/// `cache` is the sound's [`cache_file`]: what a transcript of an earlier chunk range has beside it is
/// kept, and the complete one is written there.
///
/// Finds the ASR and VAD files first (in `asr_dir` only when given, see
/// [`asr::find_asr_files`]): a missing one is a `model` error naming `pnpm fetch-asr-model`,
/// whatever else is missing. Only when there is nothing new to transcribe they aren't needed.
pub async fn transcribe(
    detail: &SessionDetail,
    listen: Listen,
    cache: &Path,
    ffmpeg_dir: Option<&Path>,
    asr_dir: Option<&Path>,
    threads: usize,
    cancel: &CancellationToken,
) -> AppResult<Transcript> {
    let (inv, segment_s, duration_s) = (&detail.chunks, media::segment_s(detail), media::duration_s(detail));
    let known = Earlier::beside(cache).and_then(|e| {
        let trimmed_s = f64::from(inv.first - e.first) * segment_s;
        let known_s = f64::from(e.last.min(inv.last) - inv.first + 1) * segment_s;
        Some((load_made(&e.path)?.cut(trimmed_s, known_s), e.last >= inv.last))
    });
    let made = match known {
        Some((made, true)) => made,
        known => {
            let known = known.and_then(|(made, _)| Some((made.resume()?, made)));
            transcribe_from(known, detail, listen, duration_s, ffmpeg_dir, asr_dir, threads, cancel).await?
        }
    };
    if let Err(e) = save_made(cache, made.clone(), detail.read_at) {
        log::warn!("could not write the transcript cache: {}", e.full());
    }
    Ok(made.transcript)
}

/// Goes on from sample `known.0` of `known.1`, or transcribes all of the recording.
#[cfg(feature = "transcription")]
#[allow(clippy::too_many_arguments)]
async fn transcribe_from(
    known: Option<(i64, Made)>,
    detail: &SessionDetail,
    listen: Listen,
    duration_s: f64,
    ffmpeg_dir: Option<&Path>,
    asr_dir: Option<&Path>,
    threads: usize,
    cancel: &CancellationToken,
) -> AppResult<Made> {
    use asr::pipeline::{self, Files, Resume};
    let (parakeet_dir, vad) = asr::find_asr_files(asr_dir)?;
    let paths = media::ffmpeg::locate(ffmpeg_dir)?;
    let files = Files { parakeet_dir, vad };
    let (dir, segment_s) = (&detail.summary.dir, media::segment_s(detail));
    let at = known.as_ref().map_or(0, |(at, _)| *at);
    if at > 0 {
        log::info!("transcript: known up to {:.0} s", at as f64 / RATE);
    }
    let new = pipeline::transcribe(
        &paths,
        dir,
        &detail.chunks,
        segment_s,
        listen,
        Resume { at },
        files,
        threads.max(1),
        cancel,
    )
    .await?;
    let known = known.map_or_else(
        || Made {
            transcript: Transcript { model: asr::model_id(), duration_s, speech_s: 0.0, segments: Vec::new() },
            heard: None,
        },
        |(_, made)| made,
    );
    Ok(known.then(at, new, duration_s))
}

#[cfg(not(feature = "transcription"))]
#[allow(clippy::too_many_arguments)]
async fn transcribe_from(
    _known: Option<(i64, Made)>,
    _detail: &SessionDetail,
    _listen: Listen,
    _duration_s: f64,
    _ffmpeg_dir: Option<&Path>,
    asr_dir: Option<&Path>,
    _threads: usize,
    _cancel: &CancellationToken,
) -> AppResult<Made> {
    asr::find_asr_files(asr_dir)?;
    Err(AppError::Model("this build has no transcription (core's `transcription` feature is off)".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Transcript {
        Transcript {
            model: asr::model_id(),
            duration_s: 60.0,
            speech_s: 5.0,
            segments: vec![Segment {
                start_s: 1.0,
                end_s: 2.0,
                text: "hi".into(),
                words: vec![Word::new(1.0, 2.0, "hi")],
                ..Default::default()
            }],
        }
    }

    #[test]
    fn a_word_is_a_triple_in_json() {
        let json = serde_json::to_string(&Word::new(1.5, 2.0, "hi")).unwrap();
        assert_eq!(json, r#"[1.5,2.0,"hi"]"#);
        assert_eq!(serde_json::from_str::<Word>(&json).unwrap(), Word::new(1.5, 2.0, "hi"));
    }

    #[test]
    fn saving_removes_transcripts_of_older_chunk_ranges_of_the_same_recording() {
        let dir = tempfile::tempdir().unwrap();
        let old = cache_path(dir.path(), "1/bg/x", 1, 10);
        let other = cache_path(dir.path(), "1/bg/y", 1, 10);
        let new = cache_path(dir.path(), "1/bg/x", 3, 12);
        save(&old, &sample()).unwrap();
        save(&other, &sample()).unwrap();
        save(&new, &sample()).unwrap();
        assert!(!old.exists());
        assert!(other.exists());
        assert_eq!(load(&new), Some(sample()));
    }

    fn segment(words: &[(f64, f64, &str)]) -> Segment {
        let words: Vec<_> = words.iter().map(|(a, b, t)| Word::new(*a, *b, *t)).collect();
        let text = words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ");
        Segment { start_s: words[0].start_s, end_s: words[words.len() - 1].end_s, text, words, ..Default::default() }
    }

    /// A minute with speech from 1 s to 5 s and from 40 s to 44 s, recognized as two chunks.
    fn minute() -> Made {
        let segments = vec![segment(&[(1.0, 2.0, "one"), (4.0, 5.0, "two")]), segment(&[(40.0, 44.0, "three")])];
        let at = |s: i64| s * RATE as i64;
        let heard = SpeechSpans { speech: vec![(at(1), at(5)), (at(40), at(44))], chunks: vec![at(1), at(40)] };
        Made { transcript: Transcript { speech_s: 8.0, segments, ..sample() }, heard: Some(heard) }
    }

    #[test]
    fn a_cut_moves_the_words_that_are_left_and_the_speech() {
        let cut = minute().cut(3.0, 57.0);
        let t = &cut.transcript;
        assert_eq!((t.duration_s, t.speech_s), (57.0, 6.0));
        assert_eq!(t.segments, [segment(&[(1.0, 2.0, "two")]), segment(&[(37.0, 41.0, "three")])]);
        assert_eq!(cut.resume(), Some(37 * RATE as i64));

        // Its newest footage is left out again.
        let cut = minute().cut(0.0, 42.0);
        assert_eq!(cut.transcript.segments, [segment(&[(1.0, 2.0, "one"), (4.0, 5.0, "two")])]);
        assert_eq!(cut.transcript.speech_s, 6.0);
    }

    #[test]
    fn it_goes_on_where_the_last_chunk_of_speech_starts() {
        assert_eq!(minute().resume(), Some(40 * RATE as i64));
        let silent = Made { transcript: sample(), heard: Some(SpeechSpans::default()) };
        assert_eq!(silent.resume(), Some(59 * RATE as i64), "just before the end");
        assert_eq!(Made { transcript: sample(), heard: None }.resume(), None, "from the start");
    }

    #[cfg(feature = "transcription")]
    #[test]
    fn the_last_chunk_of_speech_is_replaced_by_what_is_recognized_now() {
        let at = |s: i64| s * RATE as i64;
        let new = asr::pipeline::Found {
            segments: vec![segment(&[(40.0, 44.0, "three"), (59.5, 61.0, "four")])],
            speech: vec![(at(40), at(44)), (at(59), at(61))],
            chunks: vec![at(40)],
        };
        let all = minute().then(at(40), new.clone(), 66.0);
        assert_eq!(all.transcript.segments.len(), 2);
        assert_eq!(all.transcript.segments[1], new.segments[0]);
        assert_eq!((all.transcript.duration_s, all.transcript.speech_s), (66.0, 10.0));
        assert_eq!(all.resume(), Some(at(40)));
    }
}
