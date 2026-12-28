use std::path::PathBuf;

use serde::Serialize;
use steamreplay_core::app::{self, Settings};
use steamreplay_core::asr;
use steamreplay_core::error::AppError;
use steamreplay_core::media::ffmpeg::{self, FfmpegSource};
use steamreplay_core::media::laughter;

use super::discover;
use crate::{CliResult, Env};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    data_dir: PathBuf,
    cache_dir: PathBuf,
    settings_file: PathBuf,
    steam_roots: Vec<PathBuf>,
    /// The root Nightcap's pointer file names, there or not.
    nightcap_root: Option<PathBuf>,
    recordings_roots: Vec<PathBuf>,
    ffmpeg: Lookup<Ffmpeg>,
    laughter_model: Lookup<PathBuf>,
    /// The Parakeet folder (`pnpm fetch-asr-model`).
    asr_model: Lookup<PathBuf>,
    vad_model: Lookup<PathBuf>,
    /// The onnxruntime version this CLI was built with.
    onnxruntime: Option<String>,
    /// The Fireshare server the app is connected to; the token is never shown.
    fireshare: Fireshare,
    /// The last commit that changed the CLI's sources when this binary was built (see `build.rs`).
    built_from: &'static str,
}

#[derive(Serialize)]
struct Fireshare {
    url: Option<String>,
    /// Both the URL and the API token are set: `analyze` asks it for Speaker guesses.
    connected: bool,
}

#[derive(Serialize)]
struct Ffmpeg {
    path: PathBuf,
    version: String,
    source: FfmpegSource,
}

/// The result of looking for a tool: where it was found, or `{error}`. A missing tool is part of
/// the report, not a failure.
#[derive(Serialize)]
#[serde(untagged)]
enum Lookup<T> {
    Found(T),
    Missing { error: String },
}

impl<T> From<Result<T, AppError>> for Lookup<T> {
    fn from(r: Result<T, AppError>) -> Self {
        r.map_or_else(|e| Self::Missing { error: e.full() }, Self::Found)
    }
}

pub fn info(env: &Env) -> CliResult<Info> {
    let settings = Settings::read(&env.data_dir)?;
    let found = discover(env, &settings);
    let ffmpeg = ffmpeg::locate(settings.ffmpeg_dir.as_deref()).map(|p| Ffmpeg {
        path: p.ffmpeg,
        version: p.version,
        source: p.source,
    });
    Ok(Info {
        data_dir: env.data_dir.clone(),
        cache_dir: env.cache_root.clone(),
        settings_file: app::settings_file(&env.data_dir),
        steam_roots: found.steam_roots,
        nightcap_root: found.nightcap.map(|c| c.path),
        recordings_roots: found.accounts.into_iter().map(|a| a.recordings_root).collect(),
        ffmpeg: ffmpeg.into(),
        laughter_model: app::find_model_in(laughter::MODEL_FILE, settings.models_dir.as_deref()).into(),
        asr_model: asr::find_asr_dir(None).into(),
        vad_model: asr::find_vad_model(None).into(),
        onnxruntime: asr::onnxruntime_version(),
        fireshare: Fireshare { url: settings.fireshare_url.clone(), connected: settings.fireshare().is_some() },
        built_from: env!("STEAMREPLAY_BUILT_FROM"),
    })
}
