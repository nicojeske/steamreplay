//! A recording's transcript: its shape, its cache and the transcriber's entry point.
//!
//! The cache is one JSON file per recording in the `transcript` cache folder, keyed by recording
//! id and chunk range like the waveform and laughter caches. Its header carries the pipeline
//! version and the model id; a file that is missing, broken or from another pipeline or model
//! counts as "compute again".

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::asr;
use crate::error::{AppError, AppResult};
use crate::media::pyramid;
use crate::steam::recordings::SessionDetail;

/// Bumped whenever the transcription pipeline changes what it makes from the same audio.
pub const PIPELINE_VERSION: u32 = 1;

/// A word: start and end in seconds from the recording's start, and its text.
pub type Word = (f64, f64, String);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start_s: f64,
    pub end_s: f64,
    pub text: String,
    pub words: Vec<Word>,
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
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    pipeline_version: u32,
    model: String,
    transcript: Transcript,
}

pub fn cache_path(dir: &Path, session_id: &str, first: u32, last: u32) -> PathBuf {
    dir.join(format!("{}-{first}-{last}.json", pyramid::cache_stem(session_id)))
}

/// The cached transcript; a missing, old, broken or other-model file gives `None` (run again).
pub fn load(path: &Path) -> Option<Transcript> {
    let data = std::fs::read(path).ok()?;
    let file: Option<CacheFile> = serde_json::from_slice(&data).ok();
    match file {
        Some(f) if f.pipeline_version == PIPELINE_VERSION && f.model == asr::model_id() => Some(f.transcript),
        _ => {
            log::info!("ignoring old or unreadable transcript cache {}", path.display());
            None
        }
    }
}

/// Writes atomically (temp file + rename) and removes stale files of the same recording.
pub fn save(path: &Path, transcript: &Transcript) -> AppResult<()> {
    let file = CacheFile { pipeline_version: PIPELINE_VERSION, model: asr::model_id(), transcript: transcript.clone() };
    let data =
        serde_json::to_vec(&file).map_err(|e| AppError::Parse(format!("could not write the transcript: {e}")))?;
    pyramid::write_cache(path, &data)
}

/// Transcribes the recording's speech.
///
/// Finds the ASR and VAD files first (a missing one is a `model` error naming
/// `pnpm fetch-asr-model`). The computing itself is not built yet.
pub async fn transcribe(detail: &SessionDetail, threads: usize, cancel: &CancellationToken) -> AppResult<Transcript> {
    let _ = (detail, threads, cancel);
    asr::find_asr_dir(None)?;
    asr::find_vad_model(None)?;
    Err(AppError::Model("transcription is not built yet".into()))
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
                words: vec![(1.0, 2.0, "hi".into())],
            }],
        }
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
}
