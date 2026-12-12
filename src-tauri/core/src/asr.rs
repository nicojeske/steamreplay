//! The speech recognition models (Parakeet TDT 0.6b v3 int8, the NeMo mel front end, Silero VAD):
//! which files they are, their pinned checksums and where to find them on disk.
//!
//! They are not bundled with the app (~640 MB): `pnpm fetch-asr-model` puts them into the source
//! tree's `src-tauri/asr-models/`, which the installer's resource glob doesn't match. The pins live
//! here and in `scripts/fetch-asr-model.ts` (a test keeps the two in step); only the script
//! verifies checksums, a lookup just checks that the files exist.

#[cfg(feature = "transcription")]
mod mel;
#[cfg(feature = "transcription")]
mod parakeet;
#[cfg(feature = "transcription")]
pub mod pipeline;
#[cfg(feature = "transcription")]
mod runtime;
#[cfg(feature = "transcription")]
mod vad;

use std::path::{Path, PathBuf};

use crate::app::search_dirs;
use crate::error::{AppError, AppResult};

/// The ASR models folder, next to the executable in an install and in the source tree under `src-tauri/`.
pub const ASR_DIR: &str = "asr-models";
/// The Parakeet folder inside [`ASR_DIR`]: [`PARAKEET_FILES`] all live here.
pub const PARAKEET_DIR: &str = "parakeet";

/// A pinned model file: its name on disk and the sha256 of its bytes.
#[derive(Debug, Clone, Copy)]
pub struct Pin {
    pub file: &'static str,
    pub sha256: &'static str,
}

/// The Parakeet folder's files: `istupakov/parakeet-tdt-0.6b-v3-onnx` at revision
/// `37d4d29d83df16abf009c99a940e649ee9116828` (int8 encoder and decoder/joint, vocabulary, config)
/// and `nemo128.onnx`, the NeMo 128-bin mel front end from the `onnx-asr` 0.13.0 wheel (the copy in
/// the Hugging Face repo is an older, different graph). The pipeline only takes its mel filters:
/// the reference computed the features with onnx-asr's numpy port, which `asr::mel` follows.
pub const PARAKEET_FILES: [Pin; 5] = [
    Pin { file: "encoder-model.int8.onnx", sha256: "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09" },
    Pin {
        file: "decoder_joint-model.int8.onnx",
        sha256: "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70",
    },
    Pin { file: "vocab.txt", sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    Pin { file: "config.json", sha256: "666903c76b9798caf2c210afd4f6cd60b08a8dbf9800ec8d7a3bc0d2148ac466" },
    Pin { file: "nemo128.onnx", sha256: "52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07" },
];

/// The Silero VAD file in [`ASR_DIR`]: `silero_vad_v6.onnx` from `faster-whisper` 1.2.1, the version
/// that made the reference chunks.
pub const VAD_FILE: &str = "silero_vad_v6.onnx";
pub const VAD_SHA256: &str = "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2";

/// The id of the ASR model in transcripts and their caches: the first 16 hex digits of a sha1 over
/// the checksums of every pinned file (Parakeet's, `nemo128.onnx`, the VAD), so changing any of
/// them makes cached transcripts count as stale.
pub fn model_id() -> String {
    let shas: Vec<&str> = PARAKEET_FILES.iter().map(|p| p.sha256).chain([VAD_SHA256]).collect();
    model_id_of(&shas)
}

fn model_id_of(checksums: &[&str]) -> String {
    let mut hash = sha1_smol::Sha1::new();
    for sha in checksums {
        hash.update(sha.as_bytes());
        hash.update(b"\n");
    }
    hash.digest().to_string()[..16].to_owned()
}

fn source_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(ASR_DIR)
}

fn missing(what: &str, tried: &[PathBuf]) -> AppError {
    let tried: Vec<String> = tried.iter().map(|p| p.display().to_string()).collect();
    AppError::Model(format!("{what} not found (tried: {}). Run `pnpm fetch-asr-model`.", tried.join(", ")))
}

/// The Parakeet folder: the first of `dirs` (each an [`ASR_DIR`]-like folder) whose `parakeet/` has
/// every file of [`PARAKEET_FILES`].
fn find_asr_dir_in(dirs: &[PathBuf]) -> AppResult<PathBuf> {
    let candidates: Vec<PathBuf> = dirs.iter().map(|d| d.join(PARAKEET_DIR)).collect();
    candidates
        .iter()
        .find(|dir| PARAKEET_FILES.iter().all(|p| dir.join(p.file).is_file()))
        .cloned()
        .ok_or_else(|| missing("ASR model (Parakeet)", &candidates))
}

fn find_vad_in(dirs: &[PathBuf]) -> AppResult<PathBuf> {
    let candidates: Vec<PathBuf> = dirs.iter().map(|d| d.join(VAD_FILE)).collect();
    candidates.iter().find(|p| p.is_file()).cloned().ok_or_else(|| missing("VAD model (Silero)", &candidates))
}

/// The folder with the Parakeet files. The first complete one wins, in the order of
/// [`search_dirs`] with `asr-models/` and the source tree's `src-tauri/asr-models/`.
pub fn find_asr_dir(given_dir: Option<&Path>) -> AppResult<PathBuf> {
    find_asr_dir_in(&search_dirs(ASR_DIR, &source_dir(), given_dir))
}

/// The Silero VAD file, searched like [`find_asr_dir`].
pub fn find_vad_model(given_dir: Option<&Path>) -> AppResult<PathBuf> {
    find_vad_in(&search_dirs(ASR_DIR, &source_dir(), given_dir))
}

/// The Parakeet folder and the VAD file together. With `only_dir` (an [`ASR_DIR`]-like folder),
/// only that folder is searched, none of the usual places; otherwise like [`find_asr_dir`].
pub fn find_asr_files(only_dir: Option<&Path>) -> AppResult<(PathBuf, PathBuf)> {
    match only_dir {
        Some(dir) => {
            let dirs = [dir.to_path_buf()];
            Ok((find_asr_dir_in(&dirs)?, find_vad_in(&dirs)?))
        }
        None => Ok((find_asr_dir(None)?, find_vad_model(None)?)),
    }
}

/// The version of the onnxruntime this build links, or `None` when the `transcription` feature is off.
pub fn onnxruntime_version() -> Option<String> {
    #[cfg(feature = "transcription")]
    {
        Some(version_from_build_info(ort::info()))
    }
    #[cfg(not(feature = "transcription"))]
    {
        None
    }
}

/// `ORT Build Info: git-branch=rel-1.31.0, git-commit-id=…` → `1.31.0`. Without a `rel-` branch
/// (a dev build of onnxruntime) the whole build info string, so it still says something.
#[cfg(feature = "transcription")]
fn version_from_build_info(info: &str) -> String {
    info.split("git-branch=rel-")
        .nth(1)
        .and_then(|rest| rest.split([',', ' ']).next())
        .filter(|v| v.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .map_or_else(|| info.to_owned(), str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill_asr_dir(base: &Path) {
        let dir = base.join(PARAKEET_DIR);
        std::fs::create_dir_all(&dir).unwrap();
        for p in PARAKEET_FILES {
            std::fs::write(dir.join(p.file), b"x").unwrap();
        }
    }

    #[test]
    fn an_empty_callers_folder_without_fallbacks_is_a_model_error_naming_the_fetch_script() {
        let empty = tempfile::tempdir().unwrap();
        let dirs = [empty.path().to_path_buf()];
        for err in [find_asr_dir_in(&dirs).unwrap_err(), find_vad_in(&dirs).unwrap_err()] {
            assert!(matches!(err, AppError::Model(_)), "{err:?}");
            let msg = err.to_string();
            assert!(msg.contains("pnpm fetch-asr-model"), "{msg}");
            assert!(msg.contains(&empty.path().display().to_string()), "{msg}");
        }
    }

    #[test]
    fn the_first_complete_folder_wins_and_a_partial_one_is_skipped() {
        let (partial, full) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::create_dir_all(partial.path().join(PARAKEET_DIR)).unwrap();
        std::fs::write(partial.path().join(PARAKEET_DIR).join("vocab.txt"), b"x").unwrap();
        fill_asr_dir(full.path());
        let dirs = [partial.path().to_path_buf(), full.path().to_path_buf()];
        assert_eq!(find_asr_dir_in(&dirs).unwrap(), full.path().join(PARAKEET_DIR));
    }

    #[test]
    fn the_callers_folder_is_searched_first_for_the_vad_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(VAD_FILE), b"x").unwrap();
        assert_eq!(find_vad_model(Some(dir.path())).unwrap(), dir.path().join(VAD_FILE));
    }

    #[cfg(feature = "transcription")]
    #[test]
    fn the_onnxruntime_version_comes_from_the_build_info() {
        let info = "ORT Build Info: git-branch=rel-1.31.0, git-commit-id=abc, build type=Release";
        assert_eq!(version_from_build_info(info), "1.31.0");
        assert_eq!(version_from_build_info("something else"), "something else");
        let linked = onnxruntime_version().unwrap();
        assert!(linked.starts_with("1."), "{linked}");
    }

    #[test]
    fn the_model_id_changes_with_any_pinned_file() {
        let shas: Vec<&str> = PARAKEET_FILES.iter().map(|p| p.sha256).chain([VAD_SHA256]).collect();
        assert_eq!(shas.len(), 6);
        let id = model_id_of(&shas);
        assert_eq!(id, model_id());
        assert_eq!(id.len(), 16);
        assert!(id.bytes().all(|b| b.is_ascii_hexdigit()), "{id}");
        for i in 0..shas.len() {
            let mut changed = shas.clone();
            changed[i] = "0000";
            assert_ne!(model_id_of(&changed), id, "file {i} does not count");
        }
    }

    #[test]
    fn the_pins_here_are_the_ones_the_fetch_script_checks() {
        let script =
            std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/fetch-asr-model.ts"))
                .unwrap();
        for (file, sha) in PARAKEET_FILES.iter().map(|p| (p.file, p.sha256)).chain([(VAD_FILE, VAD_SHA256)]) {
            assert!(script.contains(file) && script.contains(sha), "script lacks {file} / {sha}");
        }
    }
}
