//! Thin `#[tauri::command]` wrappers. The work happens in `steam/` and `media/`.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_store::StoreExt;
use tokio_util::sync::CancellationToken;

use crate::clipboard::FileClipboard;
use crate::fireshare::{
    self, ClipContext, ClipReview, ConnectInfo, CorrectionSave, FireshareConfig, FireshareOptions, NamedSpeaker,
    QueuedClip, ReviewStates, SavedCorrection, SpeakerList, TokenCheck, UploadMeta,
};
use crate::jobs::gag_video::{GagVideo, Make};
use crate::jobs::publish::{Approval, GameChoice, Publish, Publishing};
use crate::jobs::queue::{self, QueueExport, QueueJob};
use crate::jobs::{self, ClipExporter, ClipJoiner, JobEvent, JobPhase};
use crate::media::clip_export::ExportFolder;
use crate::media::encoders::{self, Capabilities, VideoCodec};
use crate::media::export::{self, ExportModeKind, ExportPrefs, ExportRequest};
use crate::media::preview::{self, Backend, PreviewCache, PreviewInfo, PreviewMode, PreviewState, SessionSetup};
use crate::media::{MediaState, clip_export, review_clip, thumbs};
use crate::open_file;
use steamreplay_core::app as app_dirs;
use steamreplay_core::clip_files::{self, ClipOf};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights;
use steamreplay_core::ledger::{self, ExportedClip, RecentEntry, UploadedClip};
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths};
use steamreplay_core::media::laughter::{self, LaughState};
use steamreplay_core::media::listen::Listen;
use steamreplay_core::media::pyramid::Samples;
use steamreplay_core::media::spikes::{self, Spike, SpikeParams};
use steamreplay_core::media::{self, Analysis, Progress, WaveformMeta, audio, chunks};
use steamreplay_core::steam::appid;
use steamreplay_core::steam::diagnostics;
use steamreplay_core::steam::locate::{self, Discovery, RootCheck, SteamAccount};
use steamreplay_core::steam::nightcap;
use steamreplay_core::steam::recordings::{self, ChunkInventory, SessionDetail, SessionSummary};
use steamreplay_core::steam::zone;
use steamreplay_core::stored_ranges;
use steamreplay_core::tracks::{Track, TrackVolumes};

use crate::settings::{read as read_setting, write as write_setting};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryInfo {
    pub checked_roots: Vec<RootCheck>,
    pub steam_roots: Vec<PathBuf>,
    /// The root Nightcap's pointer file names; `null` without that file.
    pub nightcap: Option<RootCheck>,
    pub accounts: Vec<SteamAccount>,
    pub recordings_root_override: Option<PathBuf>,
}

fn read_path_setting(app: &AppHandle, key: &str) -> AppResult<Option<PathBuf>> {
    let store = app.store(app_dirs::SETTINGS_FILE).map_err(|e| AppError::Store(e.to_string()))?;
    Ok(store.get(key).and_then(|v| v.as_str().map(PathBuf::from)).filter(|p| !p.as_os_str().is_empty()))
}

fn discover(app: &AppHandle) -> AppResult<DiscoveryInfo> {
    let recordings_root_override = read_path_setting(app, app_dirs::RECORDINGS_ROOT_OVERRIDE_KEY)?;
    let found = locate::discover(
        &locate::candidate_roots(),
        nightcap::pointer_file().as_deref(),
        recordings_root_override.as_deref(),
    );
    let Discovery { checked_roots, steam_roots, nightcap, accounts } = found;
    Ok(DiscoveryInfo { checked_roots, steam_roots, nightcap, accounts, recordings_root_override })
}

/// Runs filesystem work off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Io(format!("background task failed: {e}").into()))?
}

#[tauri::command]
#[specta::specta]
pub async fn get_discovery_info(app: AppHandle) -> AppResult<DiscoveryInfo> {
    blocking(move || discover(&app)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_accounts(app: AppHandle) -> AppResult<Vec<SteamAccount>> {
    blocking(move || Ok(discover(&app)?.accounts)).await
}

/// All sessions of all accounts, newest first. Also refreshes the game name cache, and keys settings
/// of earlier versions by the appid these sessions tell.
#[tauri::command]
#[specta::specta]
pub async fn list_sessions(app: AppHandle) -> AppResult<Vec<SessionSummary>> {
    blocking(move || {
        let info = discover(&app)?;
        let names = locate::game_names(&info.steam_roots, true);
        let sessions = recordings::list_sessions(&info.accounts, &names, zone::this_pc);
        if let Err(e) = migrate_game_settings(&app, &sessions) {
            log::warn!("could not key the per-game settings by appid: {}", e.full());
        }
        let dir = app_dirs::data_dir()?;
        sessions.iter().for_each(|s| stored_ranges::migrate(&dir, s));
        Ok(sessions)
    })
    .await
}

/// Safe to run again and again: each step leaves what it already did.
fn migrate_game_settings(app: &AppHandle, sessions: &[SessionSummary]) -> AppResult<()> {
    fireshare::config::migrate_games(app, sessions)?;
    let mut presets = read_setting::<SpikePresets>(app, SPIKE_PRESETS_KEY).unwrap_or_default();
    if rekey_presets(&mut presets) {
        write_setting(app, SPIKE_PRESETS_KEY, Some(presets))?;
    }
    Ok(())
}

/// The status counts of those recordings `ids` that have records, for the library's cards. One
/// whose highlights file can't be read is left out.
#[tauri::command]
#[specta::specta]
pub async fn get_highlight_counts(ids: Vec<String>) -> AppResult<BTreeMap<String, highlights::StatusCounts>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || Ok(highlights::counts_of(&dir, &ids))).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_session(app: AppHandle, id: String) -> AppResult<SessionDetail> {
    blocking(move || {
        let detail = session(&app, &id)?;
        stored_ranges::migrate(&app_dirs::data_dir()?, &detail.summary);
        Ok(detail)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_recordings_root_override(app: AppHandle, path: Option<PathBuf>) -> AppResult<()> {
    let store = app.store(app_dirs::SETTINGS_FILE).map_err(|e| AppError::Store(e.to_string()))?;
    match path {
        Some(p) => {
            if !p.is_dir() {
                return Err(AppError::NotFound(format!("{} is not a folder", p.display())));
            }
            store.set(app_dirs::RECORDINGS_ROOT_OVERRIDE_KEY, p.to_string_lossy().into_owned());
        }
        None => {
            store.delete(app_dirs::RECORDINGS_ROOT_OVERRIDE_KEY);
        }
    }
    store.save().map_err(|e| AppError::Store(e.to_string()))
}

/// Text for the "Copy diagnostics" button.
#[tauri::command]
#[specta::specta]
pub async fn get_diagnostics(app: AppHandle) -> AppResult<String> {
    blocking(move || {
        let info = discover(&app)?;
        let names = locate::game_names(&info.steam_roots, true);
        let sessions = recordings::list_sessions(&info.accounts, &names, zone::this_pc);
        let DiscoveryInfo { checked_roots, steam_roots, nightcap, accounts, recordings_root_override } = info;
        let found = Discovery { checked_roots, steam_roots, nightcap, accounts };
        let report = diagnostics::report(&found, recordings_root_override.as_deref(), &sessions);
        Ok(format!("SteamReplay {}\n{report}", app.package_info().version))
    })
    .await
}

fn session(app: &AppHandle, id: &str) -> AppResult<recordings::SessionDetail> {
    let info = discover(app)?;
    let names = locate::game_names(&info.steam_roots, false);
    recordings::get_session(&info.accounts, &names, id, zone::this_pc)
}

fn waveform_cache_dir() -> AppResult<PathBuf> {
    Ok(app_dirs::cache_root()?.join(app_dirs::WAVEFORM_CACHE_DIR))
}

async fn ffmpeg_paths(app: &AppHandle, state: &MediaState) -> AppResult<FfmpegPaths> {
    if let Some(p) = state.cached_ffmpeg() {
        return Ok(p);
    }
    let app = app.clone();
    let paths = blocking(move || ffmpeg::locate(read_path_setting(&app, app_dirs::FFMPEG_DIR_KEY)?.as_deref())).await?;
    log::info!("using {} ({})", paths.ffmpeg.display(), paths.version);
    state.set_ffmpeg(Some(paths.clone()));
    Ok(paths)
}

/// Encoders and hwaccels of the current ffmpeg, probed once per ffmpeg path.
async fn capabilities(state: &MediaState, paths: &FfmpegPaths) -> Arc<Capabilities> {
    if let Some(c) = state.cached_caps(&paths.ffmpeg) {
        return c;
    }
    let caps = Arc::new(Capabilities::probe(paths, &CancellationToken::new()).await);
    state.set_caps(&paths.ffmpeg, caps.clone());
    caps
}

/// The loaded analysis of `listen`, or the one in the disk cache. Never decodes.
async fn loaded(app: &AppHandle, state: &MediaState, id: &str, listen: Listen) -> AppResult<Arc<Analysis>> {
    let key = listen.cache_id(id);
    if let Some(a) = state.get(&key, None) {
        return Ok(a);
    }
    let (app, id_owned) = (app.clone(), id.to_owned());
    let a = blocking(move || {
        let detail = session(&app, &id_owned)?;
        media::load_cached(&waveform_cache_dir()?, &detail, listen)
            .ok_or_else(|| AppError::NotFound(format!("{id_owned} has not been analysed yet")))
    })
    .await?;
    let a = Arc::new(a);
    state.put(&key, a.clone());
    Ok(a)
}

/// The sound a waveform is made of: `track`, or without one the Mix.
fn sound_of(track: Option<Track>) -> Listen {
    track.map_or(Listen::Mix, Listen::from)
}

/// Decodes the audio (or loads it from the cache) and returns the waveform layout: of the Mix, or of
/// `track` in a Recording that has separate Tracks.
/// `job_id` is chosen by the frontend, so it can call `cancel_job` while this runs.
#[tauri::command]
#[specta::specta]
pub async fn analyze_audio(
    app: AppHandle,
    state: State<'_, MediaState>,
    id: String,
    track: Option<Track>,
    job_id: String,
    progress: Channel<Progress>,
) -> AppResult<WaveformMeta> {
    let listen = sound_of(track);
    // First of all, so that a cancel during the steps before the decode counts too.
    let job = state.start_job(&job_id);
    let detail = {
        let (app, id) = (app.clone(), id.clone());
        blocking(move || session(&app, &id)).await?
    };
    if track.is_some() && !detail.separate_tracks {
        return Err(AppError::NotFound(format!("{id} has no separate Tracks")));
    }
    let key = listen.cache_id(&id);
    let listed = ((detail.chunks.first, detail.chunks.last), detail.read_at);
    if let Some(a) = state.get(&key, Some(listed)) {
        return Ok(a.meta());
    }
    let cache_dir = waveform_cache_dir()?;
    let cached = {
        let (dir, d) = (cache_dir.clone(), detail.clone());
        blocking(move || Ok(media::load_cached(&dir, &d, listen))).await?
    };
    let analysis = match cached {
        Some(a) => a,
        None => {
            let paths = ffmpeg_paths(&app, &state).await?;
            let on_progress: ffmpeg::ProgressFn = Arc::new(move |fraction| {
                let _ = progress.send(Progress { fraction });
            });
            match media::analyze(&paths, &cache_dir, &detail, listen, on_progress.clone(), &job.token).await {
                Err(e @ AppError::Cancelled) => return Err(e),
                Err(e) => {
                    // Steam may have pruned chunks while we read them: retry once with a fresh inventory.
                    log::warn!("audio analysis failed, retrying with a fresh inventory: {}", e.full());
                    let (app, id) = (app.clone(), id.clone());
                    let detail = blocking(move || session(&app, &id)).await?;
                    media::analyze(&paths, &cache_dir, &detail, listen, on_progress, &job.token).await?
                }
                Ok(a) => a,
            }
        }
    };
    let analysis = Arc::new(analysis);
    state.put(&key, analysis.clone());
    Ok(analysis.meta())
}

/// Flat `[min, max, rms]*` for `count` bins of `level` from `start_bin`, of the Mix or of `track`. `first_chunk` is
/// the layout's: bins count from there, so an analysis of a Recording trimmed since has other ones.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn get_waveform(
    app: AppHandle,
    state: State<'_, MediaState>,
    id: String,
    track: Option<Track>,
    first_chunk: u32,
    level: u8,
    start_bin: u32,
    count: u32,
) -> AppResult<Samples> {
    let analysis = loaded(&app, &state, &id, sound_of(track)).await?;
    if analysis.first != first_chunk {
        return Err(AppError::NotFound(format!("{id} was trimmed since this waveform was made")));
    }
    analysis.pyramid.slice(level.into(), start_bin as usize, count as usize)
}

/// The waveform of an uploaded Clip's file: the loaded one, the disk cache, or (`decode`) a fresh
/// decode. Keyed in memory by the cache file name, so a replaced file is decoded again.
async fn clip_analysis(
    app: &AppHandle,
    state: &MediaState,
    path: &Path,
    decode: Option<(&CancellationToken, ffmpeg::ProgressFn)>,
) -> AppResult<Arc<Analysis>> {
    check_clip_file(app, path).await?;
    let cache_dir = waveform_cache_dir()?;
    let key = {
        let (dir, p) = (cache_dir.clone(), path.to_owned());
        blocking(move || {
            media::clip_cache_file(&dir, &p).ok_or_else(|| AppError::NotFound(format!("cannot read {}", p.display())))
        })
        .await?
    };
    let key_str = key.to_string_lossy().into_owned();
    if let Some(a) = state.get(&key_str, None) {
        return Ok(a);
    }
    let cached = blocking(move || Ok(media::load_clip_cache_file(&key))).await?;
    let analysis = match (cached, decode) {
        (Some(a), _) => a,
        (None, None) => return Err(AppError::NotFound(format!("{} has not been analysed yet", path.display()))),
        (None, Some((cancel, on_progress))) => {
            let paths = ffmpeg_paths(app, state).await?;
            media::analyze_clip(&paths, &cache_dir, path, on_progress, cancel).await?
        }
    };
    let analysis = Arc::new(analysis);
    state.put(&key_str, analysis.clone());
    Ok(analysis)
}

/// Decodes the audio of an uploaded Clip's file (or loads it from the cache) and returns the
/// waveform layout. Like `analyze_audio`: `job_id` can be passed to `cancel_job`.
#[tauri::command]
#[specta::specta]
pub async fn analyze_clip_audio(
    app: AppHandle,
    state: State<'_, MediaState>,
    path: PathBuf,
    job_id: String,
    progress: Channel<Progress>,
) -> AppResult<WaveformMeta> {
    let on_progress: ffmpeg::ProgressFn = Arc::new(move |fraction| {
        let _ = progress.send(Progress { fraction });
    });
    let job = state.start_job(&job_id);
    Ok(clip_analysis(&app, &state, &path, Some((&job.token, on_progress))).await?.meta())
}

/// Flat `[min, max, rms]*` for `count` bins of `level` from `start_bin` of a Clip's waveform.
#[tauri::command]
#[specta::specta]
pub async fn get_clip_waveform(
    app: AppHandle,
    state: State<'_, MediaState>,
    path: PathBuf,
    level: u8,
    start_bin: u32,
    count: u32,
) -> AppResult<Samples> {
    clip_analysis(&app, &state, &path, None).await?.pyramid.slice(level.into(), start_bin as usize, count as usize)
}

/// Loud regions, best first. `params` defaults to [`SpikeParams::default`] and is clamped.
/// The curves are cached per analysis, so only window changes recompute them.
#[tauri::command]
#[specta::specta]
pub async fn get_spikes(
    app: AppHandle,
    state: State<'_, MediaState>,
    id: String,
    params: Option<SpikeParams>,
) -> AppResult<Vec<Spike>> {
    let a = loaded(&app, &state, &id, Listen::Mix).await?;
    let p = params.unwrap_or_default().clamped();
    blocking(move || {
        let t = std::time::Instant::now();
        let c = a.curves_for(p.short_ms, p.baseline_s);
        let t_curves = t.elapsed();
        let t = std::time::Instant::now();
        let found = spikes::regions(&c, &p);
        log::debug!("get_spikes: curves {t_curves:?}, regions {:?}", t.elapsed());
        Ok(found)
    })
    .await
}

/// `[min, max]*` of the loudness above the baseline (dB) for `count` bins of `level`, from the
/// curves of the last `get_spikes` call (or the default windows).
#[tauri::command]
#[specta::specta]
pub async fn get_loudness(
    app: AppHandle,
    state: State<'_, MediaState>,
    id: String,
    level: u8,
    start_bin: u32,
    count: u32,
) -> AppResult<Samples> {
    let a = loaded(&app, &state, &id, Listen::Mix).await?;
    blocking(move || {
        let c = a.cached_curves().unwrap_or_else(|| {
            let d = SpikeParams::default();
            a.curves_for(d.short_ms, d.baseline_s)
        });
        Ok(Samples(spikes::loudness_slice(&c, level.into(), start_bin as usize, count as usize)))
    })
    .await
}

// --- laughter (M15) -------------------------------------------------------------------------------

fn laughter_cache_dir() -> AppResult<PathBuf> {
    Ok(app_dirs::cache_root()?.join(app_dirs::LAUGHTER_CACHE_DIR))
}

/// The bundled model: `models/` in Tauri's resource folder first, then core's other places
/// (next to the executable, the source tree's `resources/models/`).
fn laughter_model(app: &AppHandle, laugh: &LaughState) -> AppResult<Arc<laughter::model::Model>> {
    let resource_models = app.path().resource_dir().ok().map(|d| d.join("models"));
    laugh.model(&app_dirs::find_model(laughter::MODEL_FILE, resource_models.as_deref())?)
}

fn laughs_from_cache(detail: &SessionDetail) -> AppResult<Option<laughter::Laughs>> {
    let (first, last) = (detail.chunks.first, detail.chunks.last);
    let path = laughter::cache_file(&laughter_cache_dir()?, detail);
    Ok(laughter::load(&path).map(|curve| laughter::Laughs {
        curve,
        duration_s: media::duration_s(detail),
        first,
        last,
    }))
}

/// The loaded laughter curve, or the one in the disk cache. Never runs the model.
async fn laughs(app: &AppHandle, laugh: &LaughState, id: &str) -> AppResult<Arc<laughter::Laughs>> {
    if let Some(l) = laugh.get(id, None) {
        return Ok(l);
    }
    let (app, id_owned) = (app.clone(), id.to_owned());
    let l = blocking(move || {
        laughs_from_cache(&session(&app, &id_owned)?)?
            .ok_or_else(|| AppError::NotFound(format!("{id_owned} has no laughter analysis yet")))
    })
    .await?;
    let l = Arc::new(l);
    laugh.put(id, l.clone());
    Ok(l)
}

/// Runs the laughter model over the session (or loads its cached curve). Start it after
/// `analyze_audio`; `job_id` works with `cancel_job` like the other jobs. Fails with kind `model`
/// when the model is missing or broken: the UI then stays with the loud moments.
#[tauri::command]
#[specta::specta]
pub async fn analyze_laughter(
    app: AppHandle,
    state: State<'_, MediaState>,
    laugh: State<'_, LaughState>,
    id: String,
    job_id: String,
    progress: Channel<Progress>,
) -> AppResult<()> {
    // First of all, as in `analyze_audio`.
    let job = state.start_job(&job_id);
    let detail = {
        let (app, id) = (app.clone(), id.clone());
        blocking(move || session(&app, &id)).await?
    };
    let (first, last) = (detail.chunks.first, detail.chunks.last);
    if laugh.get(&id, Some((first, last))).is_some() {
        return Ok(());
    }
    let cached = {
        let d = detail.clone();
        blocking(move || laughs_from_cache(&d)).await?
    };
    if let Some(l) = cached {
        laugh.put(&id, Arc::new(l));
        return Ok(());
    }
    let model = {
        let (app, laugh) = (app.clone(), laugh.inner().clone());
        blocking(move || laughter_model(&app, &laugh)).await?
    };
    let paths = ffmpeg_paths(&app, &state).await?;
    let on_progress: ffmpeg::ProgressFn = Arc::new(move |fraction| {
        let _ = progress.send(Progress { fraction });
    });
    let t = std::time::Instant::now();
    let seg = media::segment_s(&detail);
    let files = laughter::Files::of(&app_dirs::cache_root()?, &detail);
    let curve = laughter::analyze_sounds(
        &paths,
        &detail.summary.dir,
        &detail.chunks,
        seg,
        Listen::for_sounds(&detail),
        &files,
        model,
        laughter::default_threads(),
        on_progress,
        &job.token,
    )
    .await?
    .laugh;
    let duration_s = media::duration_s(&detail);
    log::info!("laughter analysis of {id}: {:.0} s of audio in {:.1} s", duration_s, t.elapsed().as_secs_f64());
    laugh.put(&id, Arc::new(laughter::Laughs { curve, duration_s, first, last }));
    Ok(())
}

/// Laughs, best first, with the laughter threshold and the shared merge gap, padding and maximum
/// of `params` (clamped).
#[tauri::command]
#[specta::specta]
pub async fn get_laughs(
    app: AppHandle,
    laugh: State<'_, LaughState>,
    id: String,
    params: Option<SpikeParams>,
) -> AppResult<Vec<Spike>> {
    let l = laughs(&app, &laugh, &id).await?;
    let p = params.unwrap_or_default().clamped();
    Ok(laughter::regions(&l.curve, l.duration_s, p.laugh_threshold, p.merge_gap_s, p.pad_s, p.max_results as usize))
}

/// The whole laughter curve: one probability per second from video time 0.
#[tauri::command]
#[specta::specta]
pub async fn get_laugh_curve(app: AppHandle, laugh: State<'_, LaughState>, id: String) -> AppResult<Vec<f32>> {
    Ok(laughs(&app, &laugh, &id).await?.curve.clone())
}

// --- spike presets (M6) ---------------------------------------------------------------------------

const SPIKE_DEFAULTS_KEY: &str = "spikeDefaults";
const SPIKE_PRESETS_KEY: &str = "spikePresets";

/// Raw JSON values, so presets from other versions still load (`spikes::params_from_json`).
type SpikePresets = HashMap<String, serde_json::Value>;

fn spike_defaults(app: &AppHandle) -> Option<SpikeParams> {
    read_setting(app, SPIKE_DEFAULTS_KEY).and_then(spikes::params_from_json)
}

/// The key of the game's preset: its 32-bit appid.
fn preset_key(app_id: &str) -> String {
    appid::of_app_id(app_id).map_or_else(|| app_id.to_owned(), |a| a.to_string())
}

/// Moves the presets that versions up to 0.15 kept under a shortcut's 64-bit id to its 32-bit appid;
/// one that is there already wins. True when something moved.
fn rekey_presets(presets: &mut SpikePresets) -> bool {
    let old: Vec<_> = presets.keys().filter(|k| preset_key(k) != **k).cloned().collect();
    for k in &old {
        if let Some(preset) = presets.remove(k) {
            presets.entry(preset_key(k)).or_insert(preset);
        }
    }
    !old.is_empty()
}

/// The game's preset, else the user's defaults, else the built-in values.
#[tauri::command]
#[specta::specta]
pub async fn get_spike_params(app: AppHandle, app_id: String) -> AppResult<SpikeParams> {
    let preset = read_setting::<SpikePresets>(&app, SPIKE_PRESETS_KEY)
        .and_then(|mut m| m.remove(&preset_key(&app_id)))
        .and_then(spikes::params_from_json);
    Ok(spikes::resolve_spike_params(preset, spike_defaults(&app)))
}

/// `None` removes the game's preset, so it follows the defaults again.
#[tauri::command]
#[specta::specta]
pub async fn set_spike_params(app: AppHandle, app_id: String, params: Option<SpikeParams>) -> AppResult<()> {
    let mut presets = read_setting::<SpikePresets>(&app, SPIKE_PRESETS_KEY).unwrap_or_default();
    match params {
        Some(p) => presets.insert(
            preset_key(&app_id),
            serde_json::to_value(p.clamped()).map_err(|e| AppError::Store(e.to_string()))?,
        ),
        None => presets.remove(&preset_key(&app_id)),
    };
    write_setting(&app, SPIKE_PRESETS_KEY, (!presets.is_empty()).then_some(presets))
}

#[tauri::command]
#[specta::specta]
pub async fn get_spike_defaults(app: AppHandle) -> AppResult<SpikeParams> {
    Ok(spikes::resolve_spike_params(None, spike_defaults(&app)))
}

/// `None` returns to the built-in defaults.
#[tauri::command]
#[specta::specta]
pub async fn set_spike_defaults(app: AppHandle, params: Option<SpikeParams>) -> AppResult<()> {
    write_setting(&app, SPIKE_DEFAULTS_KEY, params.map(|p| p.clamped()))
}

/// Removes every game's preset.
#[tauri::command]
#[specta::specta]
pub async fn clear_spike_presets(app: AppHandle) -> AppResult<()> {
    write_setting::<SpikePresets>(&app, SPIKE_PRESETS_KEY, None)
}

/// The highlights of a recording (records in time order, counts, gathered or not). A file that
/// can't be read is an error, never an empty list. As with every command that takes or returns ranges of a
/// recording, `offset_s` is the offset of the caller's video time (see [`stored_ranges`]).
#[tauri::command]
#[specta::specta]
pub async fn get_highlights(id: String, offset_s: f64) -> AppResult<highlights::Listing> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::list(&dir, &id, offset_s)).await
}

/// The clips exported from a recording since the export log exists, in time order. A file that
/// can't be read is an error, never an empty list.
#[tauri::command]
#[specta::specta]
pub async fn get_exported_clips(id: String, offset_s: f64) -> AppResult<Vec<ExportedClip>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || ledger::clips_of(&dir, &id, offset_s)).await
}

/// Ignores suggestion `highlight` of `recording`. A record that is gone is `notFound`; one whose
/// status no longer allows it is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn ignore_highlight(
    recording: String,
    offset_s: f64,
    highlight: String,
) -> AppResult<highlights::HighlightRecord> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::ignore(&dir, &recording, offset_s, &highlight)).await
}

/// Starts a running gag with record `highlight` of `recording` as its only member and its title as
/// the name. A record that is gone is `notFound`; one already in a gag is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn start_gag(recording: String, highlight: String) -> AppResult<highlights::Gag> {
    let dir = app_dirs::data_dir()?;
    let now = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
    blocking(move || highlights::start_gag(&dir, &recording, &highlight, &now)).await
}

/// Renames running gag `gag` of `recording`. A gag that is gone is `notFound`; an empty title is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn rename_gag(recording: String, gag: String, title: String) -> AppResult<highlights::Gag> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::rename_gag(&dir, &recording, &gag, &title)).await
}

/// Adds record `highlight` to running gag `gag`. A record already in a gag is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn add_gag_member(recording: String, gag: String, highlight: String) -> AppResult<highlights::Gag> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::add_gag_member(&dir, &recording, &gag, &highlight)).await
}

/// Takes record `highlight` out of running gag `gag`; the record itself is unchanged.
#[tauri::command]
#[specta::specta]
pub async fn remove_gag_member(recording: String, gag: String, highlight: String) -> AppResult<highlights::Gag> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::remove_gag_member(&dir, &recording, &gag, &highlight)).await
}

/// Deletes running gag `gag`: only the grouping, its members stay as they are.
#[tauri::command]
#[specta::specta]
pub async fn delete_gag(recording: String, gag: String) -> AppResult<()> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::delete_gag(&dir, &recording, &gag)).await
}

/// Puts a deleted running gag back as it was: Undo of a delete. An id or a member taken meanwhile is `conflict`.
#[tauri::command]
#[specta::specta]
pub async fn restore_gag(recording: String, gag: highlights::Gag) -> AppResult<highlights::Gag> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::restore_gag(&dir, &recording, &gag)).await
}

/// Ignores the members of running gag `gag` that are still suggested, in one write; returns them as written.
#[tauri::command]
#[specta::specta]
pub async fn ignore_rest_of_gag(
    recording: String,
    offset_s: f64,
    gag: String,
) -> AppResult<Vec<highlights::HighlightRecord>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::ignore_rest_of_gag(&dir, &recording, offset_s, &gag)).await
}

/// Puts record `highlight` of `recording` back among the suggestions: Undo of an ignore, or of an
/// approve (its clip is deleted). `put_back` is the range and title it had before; `None` keeps them.
#[tauri::command]
#[specta::specta]
pub async fn restore_highlight(
    recording: String,
    offset_s: f64,
    highlight: String,
    put_back: Option<highlights::TitledSegments>,
) -> AppResult<highlights::HighlightRecord> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::restore(&dir, &recording, offset_s, &highlight, put_back.as_ref())).await
}

/// The approve step of [`publish_highlight`]: record `highlight`, which the app read as `expected`,
/// becomes a kept highlight with `saved` as its range and title and `people` (Fireshare tag names).
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApproveRequest {
    pub expected: highlights::Status,
    pub saved: highlights::TitledSegments,
    pub people: Vec<String>,
    /// The volumes of the recording's Tracks in the clip; null: the Mix.
    pub tracks: Option<TrackVolumes>,
}

/// The upload step of [`publish_highlight`].
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HighlightUpload {
    /// The recording's Steam game, whose remembered Fireshare game the upload uses when `game` is null.
    pub steam_game: String,
    /// The Fireshare game picked in the approve picker, `0` for "no game"; null when the picker didn't ask.
    pub game: Option<u32>,
}

/// What a job needs of the app: the data folder, its job folder in the export cache, the cancel
/// token of job `job_id` (for `cancel_job`), and its events going down `events`.
fn job_ctx(
    job: &steamreplay_core::media::JobGuard<'_>,
    job_id: &str,
    fireshare: Option<fireshare::Client>,
    events: Channel<JobEvent>,
) -> AppResult<jobs::Ctx> {
    Ok(jobs::Ctx {
        data_dir: app_dirs::data_dir()?,
        work_dir: export_cache_dir()?.join(job_id),
        fireshare,
        cancel: job.token.clone(),
        report: Arc::new(move |e| {
            let _ = events.send(e);
        }),
    })
}

/// Publishes record `highlight` of `recording` as one job, run as `job_id`: with `approve`, exports
/// its clip (exact range, Original preset) and keeps the record; then, with `upload` and Fireshare
/// connected, uploads the clip of the record as it is then (its current title and people) and stores
/// the link on it. Without `approve` it starts at the upload (Upload and Retry from a row). Progress
/// comes down `events`; returns the end event (never an error). Undo goes through `undo_highlight_approve`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub async fn publish_highlight(
    app: AppHandle,
    state: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    recording: String,
    offset_s: f64,
    highlight: String,
    approve: Option<ApproveRequest>,
    upload: Option<HighlightUpload>,
    job_id: String,
    events: Channel<JobEvent>,
) -> AppResult<JobEvent> {
    let job = state.start_job(&job_id);
    // Not a parameter: a command can have ten.
    let publishing = app.state::<Publishing>();
    // Registered before the setup, so that Undo reaches the job from the first moment.
    let entry = publishing.enter(&recording, &highlight, job.token.clone());
    let phase = if approve.is_some() { JobPhase::Export } else { JobPhase::Upload };
    let setup = async {
        let fireshare = upload.as_ref().and_then(|_| fireshare_client(&app).ok());
        let game = upload.map(|u| GameChoice {
            picked: u.game,
            remembered: fireshare::config::game(&app, &u.steam_game, Some(&recording)),
        });
        let approve = match approve {
            Some(ApproveRequest { expected, saved, people, tracks }) => {
                let detail = {
                    let (app, id) = (app.clone(), recording.clone());
                    blocking(move || session(&app, &id)).await?
                };
                let deps = clip_deps(&app, &state, &preview, &detail).await?;
                let exporter = Arc::new(ClipExporter { deps, detail, offset_s });
                Some(Approval { exporter, expected, saved, people, tracks })
            }
            None => None,
        };
        let ctx = job_ctx(&job, &job_id, fireshare, events)?;
        Ok((ctx, Publish { recording: recording.clone(), offset_s, id: highlight.clone(), approve, upload: game }))
    };
    // A job that could not start failed in its first step; the command itself never fails.
    Ok(match setup.await {
        Ok((ctx, publish)) => entry.publish(&ctx, publish).await,
        Err(e) => JobEvent::stopped(phase, e, None),
    })
}

/// Makes the video of running gag `gag` of `recording` and/or uploads it, as one job run as
/// `job_id`. With `make`, joins the clips of its kept members (crossfade, Original preset) into
/// `<data dir>/highlights/clips/<recording>.<gag>.mp4`, replacing an earlier video, and stores it on
/// the gag; a missing clip fails the job naming it, with no partial video. With `upload` and Fireshare
/// connected, uploads the video the gag has then, titled like the gag and tagged with everyone on
/// its kept members, and stores the link on the gag. Without `make` it starts at the upload. Progress
/// comes down `events`; returns the end event (never an error).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub async fn publish_gag_video(
    app: AppHandle,
    state: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    recording: String,
    gag: String,
    make: bool,
    upload: Option<HighlightUpload>,
    job_id: String,
    events: Channel<JobEvent>,
) -> AppResult<JobEvent> {
    let job = state.start_job(&job_id);
    let phase = if make { JobPhase::Export } else { JobPhase::Upload };
    let setup = async {
        let fireshare = upload.as_ref().and_then(|_| fireshare_client(&app).ok());
        let game = upload.map(|u| GameChoice {
            picked: u.game,
            remembered: fireshare::config::game(&app, &u.steam_game, Some(&recording)),
        });
        let make = if make {
            let detail = {
                let (app, id) = (app.clone(), recording.clone());
                blocking(move || session(&app, &id)).await
            };
            // The video is made from the clips, so the recording may be gone; its machine's encoders
            // and GPU family still come from it when it is there.
            let deps = match detail {
                Ok(detail) => clip_deps(&app, &state, &preview, &detail).await?,
                Err(_) => {
                    let paths = ffmpeg_paths(&app, &state).await?;
                    let caps = capabilities(&state, &paths).await;
                    clip_export::Deps { paths, caps, backend: Backend::Software }
                }
            };
            Some(Make { joiner: Arc::new(ClipJoiner { deps }) })
        } else {
            None
        };
        let ctx = job_ctx(&job, &job_id, fireshare, events)?;
        Ok((ctx, GagVideo { recording: recording.clone(), gag: gag.clone(), make, upload: game }))
    };
    // A job that could not start failed in its first step; the command itself never fails.
    Ok(match setup.await {
        Ok((ctx, job)) => jobs::gag_video::run(&ctx, job).await,
        Err(e) => JobEvent::stopped(phase, e, None),
    })
}

/// Undo of an approve: cancels the record's running publish job and waits for it to end, then, if the
/// record is kept, puts it back among the suggestions with `before` (its range and title before the
/// approve) and deletes its clip. The restored record, or null when nothing changed. A restored record
/// with a link is still on Fireshare.
#[tauri::command]
#[specta::specta]
pub async fn undo_highlight_approve(
    publishing: State<'_, Publishing>,
    recording: String,
    offset_s: f64,
    highlight: String,
    before: highlights::TitledSegments,
) -> AppResult<Option<highlights::HighlightRecord>> {
    let dir = app_dirs::data_dir()?;
    publishing.undo(&dir, &recording, offset_s, &highlight, &before).await
}

/// What the clip export module needs of this machine: the ffmpeg, its encoders and the GPU family of
/// the preview backend.
async fn clip_deps(
    app: &AppHandle,
    state: &MediaState,
    preview: &PreviewState,
    detail: &SessionDetail,
) -> AppResult<clip_export::Deps> {
    let paths = ffmpeg_paths(app, state).await?;
    let caps = capabilities(state, &paths).await;
    let backend = preview_backend(app, preview, state, &paths, &detail.summary.dir, &detail.chunks).await;
    Ok(clip_export::Deps { paths, caps, backend })
}

/// Un-approves kept highlight `highlight` of `recording`: it becomes ignored and its clip is set aside,
/// for `undo_unapprove_highlight`, until `discard_set_aside_clip`.
#[tauri::command]
#[specta::specta]
pub async fn unapprove_highlight(
    recording: String,
    offset_s: f64,
    highlight: String,
) -> AppResult<highlights::Unapproved> {
    let dir = app_dirs::data_dir()?;
    blocking(move || highlights::unapprove(&dir, &recording, offset_s, &highlight)).await
}

/// Undo of an un-approve: `unapproved`, as `unapprove_highlight` returned it, is kept again with its
/// clip. Refused if the record changed since, also by an approve that is still running.
#[tauri::command]
#[specta::specta]
pub async fn undo_unapprove_highlight(
    publishing: State<'_, Publishing>,
    recording: String,
    offset_s: f64,
    unapproved: highlights::Unapproved,
) -> AppResult<highlights::HighlightRecord> {
    let dir = app_dirs::data_dir()?;
    publishing.undo_unapprove(&dir, &recording, offset_s, unapproved).await
}

/// Deletes the clip `file` that un-approving set aside, once its Undo is no longer offered.
#[tauri::command]
#[specta::specta]
pub async fn discard_set_aside_clip(file: String) -> AppResult<()> {
    let dir = app_dirs::data_dir()?;
    blocking(move || {
        highlights::discard_set_aside(&dir, &file);
        Ok(())
    })
    .await
}

/// Deletes the clips of un-approved highlights that a crash or quit left set aside.
pub fn clear_set_aside_clips() {
    if let Ok(dir) = app_dirs::data_dir() {
        highlights::clear_set_aside(&dir);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_job(state: State<'_, MediaState>, job_id: String) -> AppResult<()> {
    if !state.cancel_job(&job_id) {
        log::info!("cancel_job: {job_id} is not running");
    }
    Ok(())
}

/// Whether this build can update itself: the NSIS install on Windows and the AppImage on Linux.
/// A `.deb` install or `tauri dev` cannot.
#[tauri::command]
#[specta::specta]
pub fn updater_supported() -> bool {
    cfg!(windows) || (cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some())
}

/// The ffmpeg that analysis and export use.
#[tauri::command]
#[specta::specta]
pub async fn get_ffmpeg_info(app: AppHandle, state: State<'_, MediaState>) -> AppResult<FfmpegPaths> {
    ffmpeg_paths(&app, &state).await
}

/// Sets (or clears) the folder that holds ffmpeg and ffprobe.
#[tauri::command]
#[specta::specta]
pub async fn set_ffmpeg_dir(
    app: AppHandle,
    state: State<'_, MediaState>,
    path: Option<PathBuf>,
) -> AppResult<FfmpegPaths> {
    let store = app.store(app_dirs::SETTINGS_FILE).map_err(|e| AppError::Store(e.to_string()))?;
    match path {
        Some(p) => {
            let found = blocking(move || {
                let found = ffmpeg::locate(Some(&p))?;
                if found.source != ffmpeg::FfmpegSource::Settings {
                    return Err(AppError::NotFound(format!("no working ffmpeg and ffprobe in {}", p.display())));
                }
                Ok((p, found))
            })
            .await;
            let (p, found) = found?;
            store.set(app_dirs::FFMPEG_DIR_KEY, p.to_string_lossy().into_owned());
            store.save().map_err(|e| AppError::Store(e.to_string()))?;
            state.set_ffmpeg(Some(found.clone()));
            Ok(found)
        }
        None => {
            store.delete(app_dirs::FFMPEG_DIR_KEY);
            store.save().map_err(|e| AppError::Store(e.to_string()))?;
            state.set_ffmpeg(None);
            ffmpeg_paths(&app, &state).await
        }
    }
}

// --- preview (M4) -------------------------------------------------------------------------------

const PREVIEW_BACKEND_KEY: &str = "previewBackend";
const PREVIEW_DETECTED_KEY: &str = "previewBackendDetected";
const PREVIEW_CACHE_KEY: &str = "previewCacheMb";
const PREVIEW_MODE_KEY: &str = "previewMode";

/// Builds the preview state at startup: cache folder and size limit from the settings.
pub fn init_preview(app: &AppHandle) -> AppResult<PreviewState> {
    let limit = read_setting(app, PREVIEW_CACHE_KEY).unwrap_or(preview::cache::DEFAULT_LIMIT_MB);
    Ok(PreviewState::new(PreviewCache::new(app_dirs::cache_root()?.join(app_dirs::PREVIEW_CACHE_DIR), limit)))
}

/// The settings override, else the detected backend, else detects it now (a 1-chunk transcode
/// per candidate; the first CUDA start can take a few seconds).
async fn preview_backend(
    app: &AppHandle,
    preview: &PreviewState,
    media: &MediaState,
    paths: &FfmpegPaths,
    dir: &Path,
    inv: &ChunkInventory,
) -> Backend {
    if let Some(b) = read_setting::<Backend>(app, PREVIEW_BACKEND_KEY) {
        return b;
    }
    if let Some(b) = *preview.detected.lock().expect("detected lock") {
        return b;
    }
    if let Some(b) = read_setting::<Backend>(app, PREVIEW_DETECTED_KEY) {
        *preview.detected.lock().expect("detected lock") = Some(b);
        return b;
    }
    let cancel = CancellationToken::new();
    let caps = capabilities(media, paths).await;
    // Not the first one: that is deleted next, and a failed try would settle for software.
    let chunk = thumbs::middle_chunk(inv).unwrap_or(inv.first);
    let b = preview::transcode::detect(paths, &caps, dir, chunk, &preview.cache.tmp_dir(), &cancel).await;
    *preview.detected.lock().expect("detected lock") = Some(b);
    if let Err(e) = write_setting(app, PREVIEW_DETECTED_KEY, Some(b)) {
        log::warn!("could not store the preview backend: {}", e.full());
    }
    b
}

/// Opens the preview of a session. When the original video may be played (`PreviewInfo::direct`),
/// nothing is transcoded until the player asks for it (`preview_fallback`); otherwise the first
/// segments start right away.
#[tauri::command]
#[specta::specta]
pub async fn get_preview_info(
    app: AppHandle,
    media: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    id: String,
) -> AppResult<PreviewInfo> {
    let detail = {
        let (app, id) = (app.clone(), id.clone());
        blocking(move || session(&app, &id)).await?
    };
    if detail.chunks.count == 0 {
        return Err(AppError::NotFound(format!("{id} has no video chunks")));
    }
    let mode: PreviewMode = read_setting(&app, PREVIEW_MODE_KEY).unwrap_or_default();
    if let Some(s) = preview.get(&id)
        && s.inv == detail.chunks
        && s.mode == mode
    {
        return Ok(s.info());
    }
    let paths = ffmpeg_paths(&app, &media).await?;
    let dir = detail.summary.dir.clone();
    let v0 =
        chunks::probe_video_start(&paths, &dir, &detail.chunks, media::segment_s(&detail), &CancellationToken::new())
            .await?;
    {
        let (cache, id, first) = (preview.cache.clone(), id.clone(), detail.chunks.first);
        blocking(move || {
            cache.remove_stale_sessions(&id, first);
            Ok(())
        })
        .await?;
    }
    let chunk_s = detail.mpd.as_ref().map_or(3.0, |m| m.segment_duration_s);
    let direct = match (&detail.mpd, mode) {
        (Some(m), PreviewMode::Auto | PreviewMode::Original) => {
            preview::direct_info(&detail.chunks, chunk_s, v0, &m.video.codecs, &m.audio.codecs)
        }
        _ => None,
    };
    let tracks = (detail.mpd.as_ref())
        .filter(|_| detail.separate_tracks)
        .and_then(|m| preview::track_chunks(&detail.chunks, chunk_s, v0, &m.audio.codecs));
    let backend = match direct {
        Some(_) => None,
        None => Some(preview_backend(&app, &preview, &media, &paths, &dir, &detail.chunks).await),
    };
    let session =
        preview.open(SessionSetup { id, dir, inv: detail.chunks, chunk_s, v0, paths, backend, mode, direct, tracks });
    session.set_playhead(0.0);
    Ok(session.info())
}

/// The player cannot play the original video: turns on transcoding (detecting the backend if
/// needed) and prepares the segments around `t`.
#[tauri::command]
#[specta::specta]
pub async fn preview_fallback(
    app: AppHandle,
    media: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    id: String,
    t: f64,
) -> AppResult<PreviewInfo> {
    let session = preview.get(&id).ok_or_else(|| AppError::NotFound(format!("preview of {id} is not open")))?;
    if !session.is_transcoding() {
        let paths = ffmpeg_paths(&app, &media).await?;
        let b = preview_backend(&app, &preview, &media, &paths, session.dir(), &session.inv).await;
        log::info!("preview of {id}: original video not playable, transcoding with {b:?}");
        session.enable_transcoding(b);
    }
    session.set_playhead(t);
    Ok(session.info())
}

/// Reorders the preview queue around the playhead (video time in seconds).
#[tauri::command]
#[specta::specta]
pub async fn preview_playhead(preview: State<'_, PreviewState>, id: String, t: f64) -> AppResult<()> {
    if let Some(s) = preview.get(&id) {
        s.set_playhead(t);
    }
    Ok(())
}

/// Stops the session's preview jobs.
#[tauri::command]
#[specta::specta]
pub async fn preview_close(preview: State<'_, PreviewState>, id: String) -> AppResult<()> {
    preview.close(&id);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSettings {
    pub mode: PreviewMode,
    /// Chosen in the settings; `None` means detect automatically.
    pub backend: Option<Backend>,
    pub detected: Option<Backend>,
    pub cache_mb: u32,
    #[specta(type = specta_typescript::Number)]
    pub cache_bytes: u64,
}

#[tauri::command]
#[specta::specta]
pub async fn get_preview_settings(app: AppHandle, preview: State<'_, PreviewState>) -> AppResult<PreviewSettings> {
    let cache = preview.cache.clone();
    let cache_bytes = blocking(move || Ok(cache.size())).await?;
    let detected = *preview.detected.lock().expect("detected lock");
    Ok(PreviewSettings {
        mode: read_setting(&app, PREVIEW_MODE_KEY).unwrap_or_default(),
        backend: read_setting(&app, PREVIEW_BACKEND_KEY),
        detected: detected.or_else(|| read_setting(&app, PREVIEW_DETECTED_KEY)),
        cache_mb: (preview.cache.limit_bytes() / 1024 / 1024) as u32,
        cache_bytes,
    })
}

/// `backend: None` returns to automatic detection, which runs again the next time a preview
/// transcodes. A new `mode` applies the next time a preview opens.
#[tauri::command]
#[specta::specta]
pub async fn set_preview_settings(
    app: AppHandle,
    preview: State<'_, PreviewState>,
    mode: PreviewMode,
    backend: Option<Backend>,
    cache_mb: u32,
) -> AppResult<()> {
    let cache_mb = cache_mb.max(100);
    write_setting(&app, PREVIEW_MODE_KEY, Some(mode))?;
    write_setting(&app, PREVIEW_BACKEND_KEY, backend)?;
    write_setting(&app, PREVIEW_CACHE_KEY, Some(cache_mb))?;
    match backend {
        Some(b) => preview.set_backend(b),
        None => {
            *preview.detected.lock().expect("detected lock") = None;
            write_setting::<Backend>(&app, PREVIEW_DETECTED_KEY, None)?;
        }
    }
    preview.cache.set_limit_mb(cache_mb);
    let cache = preview.cache.clone();
    blocking(move || {
        cache.evict();
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn clear_preview_cache(preview: State<'_, PreviewState>) -> AppResult<()> {
    let cache = preview.cache.clone();
    blocking(move || {
        cache.clear();
        Ok(())
    })
    .await
}

// --- export (M3, M5) --------------------------------------------------------------------------------

fn export_cache_dir() -> AppResult<PathBuf> {
    Ok(app_dirs::cache_root()?.join(app_dirs::EXPORT_CACHE_DIR))
}

/// Removes job folders left behind by a crash.
pub fn clean_export_cache() {
    if let Ok(dir) = export_cache_dir() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

const EXPORT_DIR_KEY: &str = "exportDirOverride";

/// The override from the settings, else the account's `ExportDirectory`, else the system video
/// folder, else `~/Videos`.
fn export_dir(app: &AppHandle, account_id: &str) -> AppResult<PathBuf> {
    if let Some(d) = read_path_setting(app, EXPORT_DIR_KEY)? {
        return Ok(d);
    }
    let info = discover(app)?;
    if let Some(d) = info.accounts.into_iter().find(|a| a.account_id == account_id).and_then(|a| a.export_dir) {
        return Ok(d);
    }
    app.path()
        .video_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Videos")))
        .map_err(|e| AppError::Io(format!("no export folder: {e}").into()))
}

/// `<dir>/<Game>_<date>.mp4` for the in point, made unique; `dir`: the export folder when `None`.
#[tauri::command]
#[specta::specta]
pub async fn default_export_path(app: AppHandle, id: String, in_s: f64, dir: Option<PathBuf>) -> AppResult<PathBuf> {
    blocking(move || {
        let detail = session(&app, &id)?;
        let dir = match dir {
            Some(dir) => dir,
            None => export_dir(&app, &detail.summary.account_id)?,
        };
        clip_export::default_path(&detail, &dir, in_s)
    })
    .await
}

/// The folder an export goes to when the user does not choose one.
#[tauri::command]
#[specta::specta]
pub async fn default_export_dir(app: AppHandle, id: String) -> AppResult<PathBuf> {
    blocking(move || export_dir(&app, &session(&app, &id)?.summary.account_id)).await
}

/// Whether an export can go into `dir`, a folder the user typed.
#[tauri::command]
#[specta::specta]
pub async fn check_export_dir(dir: PathBuf) -> AppResult<ExportFolder> {
    blocking(move || Ok(clip_export::check_folder(&dir))).await
}

/// Makes the missing folder `dir`, with the ones above it.
#[tauri::command]
#[specta::specta]
pub async fn create_export_dir(dir: PathBuf) -> AppResult<()> {
    blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| {
            log::warn!("could not create {}: {e}", dir.display());
            AppError::Io(format!("Couldn't create {}. Check the path and your rights there.", dir.display()).into())
        })
    })
    .await
}

/// A job of the export queue: export the selection, upload a file, or both.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportJobRequest {
    /// Export this selection; null for an upload-only job.
    pub export: Option<ExportRequest>,
    /// The file an upload-only job uploads.
    pub path: Option<PathBuf>,
    /// The recording an upload-only job's file was exported from, when known: its export log gets the link.
    pub recording: Option<String>,
    /// Upload the clip with these details; null: no upload.
    pub upload: Option<UploadMeta>,
}

/// Runs a job of the export queue as `job_id` (for `cancel_job`): exports the selection (re-encode) and records it in the Clip ledger, uploads the clip or file unless the server already
/// has it, and attaches the share link in the Clip ledger. Progress comes down `events`; returns the
/// end event (never an error).
#[tauri::command]
#[specta::specta]
pub async fn run_export_job(
    app: AppHandle,
    state: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    req: ExportJobRequest,
    job_id: String,
    events: Channel<JobEvent>,
) -> AppResult<JobEvent> {
    let job = state.start_job(&job_id);
    let phase = if req.export.is_some() { JobPhase::Export } else { JobPhase::Upload };
    let setup = async {
        let ExportJobRequest { export, path, recording, upload } = req;
        let export = match export {
            Some(spec) => {
                let (detail, dir) = {
                    let (app, spec) = (app.clone(), spec.clone());
                    blocking(move || {
                        let detail = session(&app, &spec.id)?;
                        let dir = match spec.dir {
                            // A typed folder is never made on the way: the user is asked first, and it
                            // may have gone since (a drive that was taken out, before a Retry).
                            Some(d) => match clip_export::folder_message(&d, clip_export::check_folder(&d)) {
                                Some(problem) => return Err(AppError::NotFound(problem)),
                                None => d,
                            },
                            None => export_dir(&app, &detail.summary.account_id)?,
                        };
                        Ok((detail, dir))
                    })
                    .await?
                };
                let deps = clip_deps(&app, &state, &preview, &detail).await?;
                Some(QueueExport {
                    recording: spec.id,
                    offset_s: spec.offset_s,
                    game_name: detail.summary.game_name.clone(),
                    segments: spec.segments,
                    name: spec.name,
                    dir,
                    opts: spec.opts,
                    preset: spec.preset,
                    tracks: spec.tracks.filter(|t| detail.separate_tracks && !t.is_mix()),
                    exporter: Arc::new(ClipExporter { deps, detail, offset_s: spec.offset_s }),
                })
            }
            None => None,
        };
        let fireshare = upload.as_ref().and_then(|_| fireshare_client(&app).ok());
        let ctx = job_ctx(&job, &job_id, fireshare, events)?;
        Ok((ctx, QueueJob { export, path, recording, upload }))
    };
    // A job that could not start failed in its first step; the command itself never fails.
    Ok(match setup.await {
        Ok((ctx, job)) => queue::run(&ctx, job).await,
        Err(e) => JobEvent::stopped(phase, e, None),
    })
}

/// Codecs a precise export can use with this ffmpeg and the session's GPU family.
#[tauri::command]
#[specta::specta]
pub async fn get_export_capabilities(
    app: AppHandle,
    state: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    id: String,
) -> AppResult<Vec<VideoCodec>> {
    let detail = {
        let (app, id) = (app.clone(), id.clone());
        blocking(move || session(&app, &id)).await?
    };
    let paths = ffmpeg_paths(&app, &state).await?;
    let caps = capabilities(&state, &paths).await;
    let backend = preview_backend(&app, &preview, &state, &paths, &detail.summary.dir, &detail.chunks).await;
    Ok(VideoCodec::ALL.into_iter().filter(|&c| encoders::choose(backend, c, &caps).is_some()).collect())
}

const TRACK_VOLUMES_KEY: &str = "trackVolumes";

/// The volumes of the Tracks that a Nightcap Recording opens with.
#[tauri::command]
#[specta::specta]
pub async fn get_track_volumes(app: AppHandle) -> AppResult<TrackVolumes> {
    Ok(read_setting(&app, TRACK_VOLUMES_KEY).unwrap_or_default())
}

#[tauri::command]
#[specta::specta]
pub async fn set_track_volumes(app: AppHandle, volumes: TrackVolumes) -> AppResult<()> {
    write_setting(&app, TRACK_VOLUMES_KEY, Some(volumes))
}

const EXPORT_MODE_KEY: &str = "exportMode";
const EXPORT_PRECISE_KEY: &str = "exportPrecise";

/// The preset and custom options the next export starts with ([`export::starting_prefs`]).
#[tauri::command]
#[specta::specta]
pub async fn get_export_prefs(app: AppHandle) -> AppResult<ExportPrefs> {
    Ok(export::starting_prefs(read_setting(&app, EXPORT_MODE_KEY), read_setting(&app, EXPORT_PRECISE_KEY)))
}

#[tauri::command]
#[specta::specta]
pub async fn set_export_prefs(app: AppHandle, prefs: ExportPrefs) -> AppResult<()> {
    write_setting(&app, EXPORT_PRECISE_KEY, Some(prefs))?;
    // What the removed Fast mode left; without it the stored preset counts from now on.
    write_setting::<ExportModeKind>(&app, EXPORT_MODE_KEY, None)
}

#[tauri::command]
#[specta::specta]
pub async fn get_export_dir_override(app: AppHandle) -> AppResult<Option<PathBuf>> {
    read_path_setting(&app, EXPORT_DIR_KEY)
}

/// `None` returns to the account's Steam export folder.
#[tauri::command]
#[specta::specta]
pub async fn set_export_dir_override(app: AppHandle, path: Option<PathBuf>) -> AppResult<()> {
    if let Some(p) = &path
        && !p.is_dir()
    {
        return Err(AppError::NotFound(format!("{} is not a folder", p.display())));
    }
    write_setting(&app, EXPORT_DIR_KEY, path.map(|p| p.to_string_lossy().into_owned()))
}

/// Every logged clip of a recording with whether its file exists, hidden ones too: what a new export
/// is compared with.
#[tauri::command]
#[specta::specta]
pub async fn get_logged_clips(id: String, offset_s: f64) -> AppResult<Vec<RecentEntry>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || ledger::clips_with_files(&dir, &id, offset_s)).await
}

/// The newest 20 exported clips of all recordings, newest first, with whether each file still exists.
/// `offsets` holds the `offsetS` of each recording the app has read; times of the others count from their
/// recording's start.
#[tauri::command]
#[specta::specta]
pub async fn get_recent_exports(offsets: HashMap<String, f64>) -> AppResult<Vec<RecentEntry>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || ledger::recent_at(&dir, &offsets)).await
}

/// Hides an exported clip from Recent exports; it stays in its recording's export log.
#[tauri::command]
#[specta::specta]
pub async fn remove_recent_export(path: PathBuf) -> AppResult<()> {
    let dir = app_dirs::data_dir()?;
    blocking(move || ledger::remove_from_recent(&dir, &path)).await
}

/// Puts a clip's file on the system's clipboard. If the file is gone, the clipboard stays as it was.
#[tauri::command]
#[specta::specta]
pub async fn copy_file(app: AppHandle, path: PathBuf) -> AppResult<()> {
    blocking(move || app.state::<FileClipboard>().copy_file(&path)).await
}

/// Runs `then` on the file of the kept highlight or gag video `of` of `recording`. An error says only the reason: the app
/// knows what it asked for.
async fn with_clip(
    recording: String,
    of: ClipOf,
    then: impl FnOnce(&Path) -> AppResult<()> + Send + 'static,
) -> AppResult<()> {
    let dir = app_dirs::data_dir()?;
    blocking(move || then(&clip_files::find(&dir, &recording, &of)?)).await
}

/// Plays a kept highlight's clip or a gag's video in the system's video player.
#[tauri::command]
#[specta::specta]
pub async fn play_clip(recording: String, of: ClipOf) -> AppResult<()> {
    with_clip(recording, of, open_file::play).await
}

/// Shows a kept highlight's clip or a gag's video in the system's file manager.
#[tauri::command]
#[specta::specta]
pub async fn show_clip_in_folder(recording: String, of: ClipOf) -> AppResult<()> {
    with_clip(recording, of, open_file::show_in_folder).await
}

/// Shows an exported clip in the system's file manager. An error says only the reason.
#[tauri::command]
#[specta::specta]
pub async fn show_in_folder(path: PathBuf) -> AppResult<()> {
    blocking(move || open_file::show_in_folder(&path)).await
}

/// Puts the file of a kept highlight's clip or a gag's video on the system's clipboard. If it is gone,
/// the clipboard stays as it was.
#[tauri::command]
#[specta::specta]
pub async fn copy_clip(app: AppHandle, recording: String, of: ClipOf) -> AppResult<()> {
    with_clip(recording, of, move |path| app.state::<FileClipboard>().copy_file(path)).await
}

// --- Fireshare (M10) ------------------------------------------------------------------------------

fn fireshare_client(app: &AppHandle) -> AppResult<fireshare::Client> {
    fireshare::config::client(app)
}

#[tauri::command]
#[specta::specta]
pub async fn get_fireshare_config(app: AppHandle) -> AppResult<FireshareConfig> {
    Ok(fireshare::config::get(&app))
}

/// `url`: `None` or empty clears it. `token`: `None` keeps the stored one, `""` removes it.
#[tauri::command]
#[specta::specta]
pub async fn set_fireshare_config(
    app: AppHandle,
    url: Option<String>,
    token: Option<String>,
) -> AppResult<FireshareConfig> {
    fireshare::config::set(&app, url, token)
}

/// The user name of the stored token, or that the server rejected the token.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_check(app: AppHandle) -> AppResult<TokenCheck> {
    fireshare_client(&app)?.check_token().await
}

#[tauri::command]
#[specta::specta]
pub async fn fireshare_options(app: AppHandle) -> AppResult<FireshareOptions> {
    fireshare_client(&app)?.options().await
}

/// Starts connecting to the server at `url` (M12) and stores the URL. The user approves
/// `verification_url` in the browser; `fireshare_connect_wait` then collects the token.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_connect_start(app: AppHandle, url: String) -> AppResult<ConnectInfo> {
    fireshare::config::connect_start(&app, &url).await
}

/// Waits for the approval of the started connection and stores the new token, replacing (and
/// revoking) the old one. Returns the user name. `job_id` is for `cancel_job`.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_connect_wait(app: AppHandle, state: State<'_, MediaState>, job_id: String) -> AppResult<String> {
    let job = state.start_job(&job_id);
    fireshare::config::connect_wait(&app, &job.token).await
}

/// Deletes the token on the server (best effort) and forgets it. The URL stays.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_disconnect(app: AppHandle) -> AppResult<FireshareConfig> {
    fireshare::config::disconnect(&app).await
}

/// The Fireshare game last chosen for the game of `recording`, which is called `steam_game`.
/// `recording`: `None` when what is uploaded isn't known to be of one.
#[tauri::command]
#[specta::specta]
pub async fn get_fireshare_game(
    app: AppHandle,
    steam_game: String,
    recording: Option<String>,
) -> AppResult<Option<u32>> {
    Ok(fireshare::config::game(&app, &steam_game, recording.as_deref()))
}

/// `None` forgets the game.
#[tauri::command]
#[specta::specta]
pub async fn set_fireshare_game(
    app: AppHandle,
    steam_game: String,
    recording: Option<String>,
    game_id: Option<u32>,
) -> AppResult<()> {
    fireshare::config::set_game(&app, steam_game, recording.as_deref(), game_id)
}

/// The Fireshare tag names of the last approval with Fireshare connected; they start ticked in the
/// next approve picker.
#[tauri::command]
#[specta::specta]
pub async fn get_fireshare_last_people(app: AppHandle) -> AppResult<Vec<String>> {
    Ok(fireshare::config::last_people(&app))
}

#[tauri::command]
#[specta::specta]
pub async fn set_fireshare_last_people(app: AppHandle, people: Vec<String>) -> AppResult<()> {
    fireshare::config::set_last_people(&app, people)
}

/// A Person Fireshare's Voice Profiles guessed in a line of a Recording transcript: the Person's
/// tag on Fireshare and their name when the guess was fetched.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GuessedPerson {
    /// `None` for the "You are" Person: their tag is the one with this name.
    pub tag_id: Option<u32>,
    pub name: String,
}

/// The people whose Speaker guesses fall inside `ranges` (the Segments an approve would save) of
/// recording `id`, and the "You are" Person when they speak there on the Mic Track, from the cache `steamreplay-cli analyze` left. Never calls Fireshare; no cache
/// means nobody. The approve picker starts with them ticked.
#[tauri::command]
#[specta::specta]
pub async fn get_guessed_people(
    app: AppHandle,
    id: String,
    offset_s: f64,
    ranges: Vec<highlights::Segment>,
) -> AppResult<Vec<GuessedPerson>> {
    blocking(move || {
        let detail = session(&app, &id)?;
        let ranges = highlights::moved_segments(&ranges, offset_s - detail.offset_s);
        let ranges: Vec<(f64, f64)> = ranges.iter().map(|s| (s.start_s, s.end_s)).collect();
        let you = fireshare::you::stored(&app);
        let people = steamreplay_core::speakers::people_in(&app_dirs::cache_root()?, &detail, you.as_ref(), &ranges);
        // A tag id Fireshare's `Tag` can't hold can't be offered either.
        Ok(people
            .into_iter()
            .filter_map(|p| {
                let tag_id = p.tag_id.map(u32::try_from).transpose().ok()?;
                Some(GuessedPerson { tag_id, name: p.name })
            })
            .collect())
    })
    .await
}

/// Every clip SteamReplay uploaded, across all recordings: highlights and exports with a share link.
#[tauri::command]
#[specta::specta]
pub async fn list_uploaded_clips() -> AppResult<Vec<UploadedClip>> {
    let dir = app_dirs::data_dir()?;
    blocking(move || ledger::uploaded(&dir)).await
}

/// Where the clips with these video ids stand on Fireshare. A Fireshare without review support
/// answers `supported: false` and no clips, which is no error.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_review_states(app: AppHandle, video_ids: Vec<String>) -> AppResult<ReviewStates> {
    fireshare_client(&app)?.review_states(&video_ids).await
}

/// Every clip on Fireshare that waits for a review by this account, longest waiting first. Only for a
/// Fireshare whose review states say `tokenQueue`.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_review_queue(app: AppHandle) -> AppResult<Vec<QueuedClip>> {
    fireshare_client(&app)?.review_queue().await
}

/// What the clip editor needs of a clip's Clip Context on Fireshare.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_clip_context(app: AppHandle, video_id: String) -> AppResult<ClipContext> {
    fireshare_client(&app)?.clip_context(&video_id).await
}

/// Saves a clip's whole Correction. A save extending a Correction that is gone fails with the
/// `correctionReset` kind, one made on an older state of the clip with `correctionOutdated` and
/// who changed it; a refusal for missing edit rights carries Fireshare's message.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_save_correction(
    app: AppHandle,
    video_id: String,
    save: CorrectionSave,
) -> AppResult<SavedCorrection> {
    fireshare_client(&app)?.save_correction(&video_id, &save).await
}

/// Revert to Scribe: deletes the clip's Correction and its reviewed mark. `base` says
/// what was loaded, as for a save: a clip changed since is refused as outdated.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_revert_correction(
    app: AppHandle,
    video_id: String,
    base: Option<fireshare::CorrectionBase>,
) -> AppResult<()> {
    fireshare_client(&app)?.revert_correction(&video_id, base.as_ref()).await
}

/// A clip's Speakers as Fireshare names them now, and every Person to pick from.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_speakers(app: AppHandle, video_id: String) -> AppResult<SpeakerList> {
    let list = fireshare_client(&app)?.speakers(&video_id).await?;
    fireshare::you::refresh(&app, &list.persons);
    Ok(list)
}

/// Every Person on the connected Fireshare. Brings the name in "You are" up to date.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_persons(app: AppHandle) -> AppResult<Vec<fireshare::Person>> {
    let persons = fireshare::you::persons(&fireshare_client(&app)?).await?;
    fireshare::you::refresh(&app, &persons);
    Ok(persons)
}

/// The "You are" Person, who speaks on the Mic Track; `null` when nobody is chosen.
#[tauri::command]
#[specta::specta]
pub async fn get_you_are(app: AppHandle) -> AppResult<Option<app_dirs::You>> {
    Ok(fireshare::you::stored(&app))
}

/// Chooses the "You are" Person among those of the connected Fireshare, or nobody.
#[tauri::command]
#[specta::specta]
pub async fn set_you_are(app: AppHandle, person: Option<fireshare::Person>) -> AppResult<()> {
    fireshare::you::set(&app, person)
}

/// Names a clip's Speaker as a Person (`null`: anonymous); the Speaker as named now, and whose
/// Correction the name went into, if one was started meanwhile. Used for names-only edits on a clip
/// with no Correction.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_set_speaker_person(
    app: AppHandle,
    video_id: String,
    label: String,
    person_id: Option<u32>,
) -> AppResult<NamedSpeaker> {
    fireshare_client(&app)?.set_speaker_person(&video_id, &label, person_id).await
}

/// Marks a clip reviewed (`true`) or removes the mark; the clip's new review section.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_set_reviewed(app: AppHandle, video_id: String, reviewed: bool) -> AppResult<ClipReview> {
    fireshare_client(&app)?.set_reviewed(&video_id, reviewed).await
}

/// Reports a clip as open for review by this account, for 2 minutes; the names of the others who have it
/// open now. With `onlyIfFree`, nothing is reported if there are any. Only for a Fireshare whose review
/// states say `tokenQueue`.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_report_reviewing(
    app: AppHandle,
    video_id: String,
    only_if_free: bool,
) -> AppResult<Vec<String>> {
    fireshare_client(&app)?.report_reviewing(&video_id, only_if_free).await
}

/// Withdraws that report.
#[tauri::command]
#[specta::specta]
pub async fn fireshare_leave_reviewing(app: AppHandle, video_id: String) -> AppResult<()> {
    fireshare_client(&app)?.leave_reviewing(&video_id).await
}

/// The clip the clip editor has open and the one it fetches ahead, by video id, in place of the ones before.
/// Their downloads stay in the preview cache whatever its limit; downloads of any other clip stop. Not
/// `async`, so that calls arrive in the order they were made.
#[tauri::command]
#[specta::specta]
pub fn need_review_clips(preview: State<'_, PreviewState>, open: Option<String>, ahead: Option<String>) {
    if open.is_none() {
        preview.cache.set_playing(None);
    }
    preview.cache.downloads.need(&[open, ahead].into_iter().flatten().collect::<Vec<_>>());
}

/// Downloads the video of a clip on Fireshare that `need_review_clips` named, and returns its file. A file
/// that is there already is used if Fireshare still has the same one. Waits for its turn: one download runs
/// at a time. Ends as `cancelled` once the clip isn't needed any more.
#[tauri::command]
#[specta::specta]
pub async fn download_review_clip(
    app: AppHandle,
    preview: State<'_, PreviewState>,
    video_id: String,
    progress: Channel<Progress>,
) -> AppResult<PathBuf> {
    let client = fireshare_client(&app)?;
    let downloads = &preview.cache.downloads;
    let to = downloads
        .path(client.server(), &video_id)
        .ok_or_else(|| AppError::NotFound(format!("`{video_id}` is no Fireshare video id")))?;
    let cancel = downloads.token(&video_id).ok_or(AppError::Cancelled)?;
    let _turn = tokio::select! {
        () = cancel.cancelled() => return Err(AppError::Cancelled),
        turn = downloads.turn.lock() => turn,
    };
    // Its pieces are small and many: one report per percent.
    let reported = std::sync::atomic::AtomicU32::new(u32::MAX);
    let on_progress: ffmpeg::ProgressFn = Arc::new(move |fraction| {
        let percent = (fraction * 100.0) as u32;
        if reported.swap(percent, std::sync::atomic::Ordering::Relaxed) != percent {
            let _ = progress.send(Progress { fraction });
        }
    });
    let downloaded = client.download_review_video(&video_id, &to, &on_progress, &cancel).await;
    let cache = preview.cache.clone();
    blocking(move || {
        cache.evict();
        Ok(())
    })
    .await?;
    downloaded.map(|()| to)
}

/// Opens a clip's file on this PC for the clip editor; its number in `replay://localhost/clip/<n>.mp4`.
/// Only the clip file of an upload SteamReplay lists or a downloaded one can be opened.
#[tauri::command]
#[specta::specta]
pub async fn open_review_clip(app: AppHandle, preview: State<'_, PreviewState>, path: PathBuf) -> AppResult<u32> {
    check_clip_file(&app, &path).await?;
    if preview.cache.downloads.has(&path) {
        preview.cache.touch(&path);
    }
    preview.cache.set_playing(Some(path.clone()));
    Ok(review_clip::open(path))
}

/// Why the clip editor plays the proxy of a downloaded video although the player would raise no error for
/// it. `None` also for any other file, and without ffmpeg or if it can't be probed: then there is no proxy to
/// make, or the player says what is wrong.
#[tauri::command]
#[specta::specta]
pub async fn check_review_video(
    app: AppHandle,
    media: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    path: PathBuf,
) -> AppResult<Option<review_clip::CopyReason>> {
    if !preview.cache.downloads.has(&path) {
        return Ok(None);
    }
    let checked = async {
        let paths = ffmpeg_paths(&app, &media).await?;
        review_clip::copy_reason(&paths, &path, review_clip::LARGEST_AS_IS, &CancellationToken::new()).await
    };
    Ok(checked.await.unwrap_or_else(|e| {
        log::warn!("can't check {}: {}", path.display(), e.full());
        None
    }))
}

/// Opens the proxy of a clip for the clip editor, when the webview cannot decode the clip
/// itself: a 720p H.264 copy in the preview cache, made on the first call (seconds with a GPU
/// encoder, longer in software). Same number scheme as `open_review_clip`.
#[tauri::command]
#[specta::specta]
pub async fn open_review_clip_proxy(
    app: AppHandle,
    media: State<'_, MediaState>,
    preview: State<'_, PreviewState>,
    path: PathBuf,
) -> AppResult<u32> {
    check_clip_file(&app, &path).await?;
    let downloaded = preview.cache.downloads.has(&path);
    if downloaded {
        preview.cache.touch(&path);
    }
    let meta = tokio::fs::metadata(&path).await.map_err(|e| AppError::io(path.display(), e))?;
    let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
    let out = review_clip::proxy_path(&preview.cache.root, &path, meta.len(), modified);
    preview.cache.set_playing(Some(out.clone()));
    if out.is_file() {
        preview.cache.touch(&out);
        return Ok(review_clip::open(out));
    }
    let paths = ffmpeg_paths(&app, &media).await?;
    let caps = capabilities(&media, &paths).await;
    // The preview's backend first; the rest in detection order, software last.
    let preferred = read_setting::<Backend>(&app, PREVIEW_BACKEND_KEY)
        .or(*preview.detected.lock().expect("detected lock"))
        .or_else(|| read_setting::<Backend>(&app, PREVIEW_DETECTED_KEY));
    let mut order: Vec<Backend> = preferred.into_iter().collect();
    order.extend(preview::transcode::available(&caps).into_iter().filter(|b| Some(*b) != preferred));
    if !order.contains(&Backend::Software) {
        order.push(Backend::Software);
    }
    let sound = if downloaded { review_clip::Sound::Any } else { review_clip::Sound::Aac };
    let started = std::time::Instant::now();
    let used = review_clip::make_proxy(&paths, &order, &path, sound, &out, &CancellationToken::new()).await?;
    log::info!("clip proxy of {} with {used:?} in {:?}", path.display(), started.elapsed());
    let cache = preview.cache.clone();
    blocking(move || {
        cache.evict();
        Ok(())
    })
    .await?;
    Ok(review_clip::open(out))
}

/// The sound of a clip's file from second `from_s` to `to_s` for the `replay://` protocol, see `audio::excerpt`.
pub async fn clip_sound(app: &AppHandle, path: &Path, from_s: f64, to_s: f64) -> AppResult<Vec<u8>> {
    check_clip_file(app, path).await?;
    let paths = ffmpeg_paths(app, &app.state::<MediaState>()).await?;
    audio::excerpt(&paths, path, from_s, to_s, &CancellationToken::new()).await
}

/// Only the clip file of an upload SteamReplay lists or a video in the download folder may be played or
/// analysed.
async fn check_clip_file(app: &AppHandle, path: &Path) -> AppResult<()> {
    if app.state::<PreviewState>().cache.downloads.has(path) {
        return Ok(());
    }
    let dir = app_dirs::data_dir()?;
    let file = path.to_owned();
    if !blocking(move || ledger::is_uploaded_on_disk(&dir, &file)).await? {
        return Err(AppError::NotFound(format!("{} is no uploaded or downloaded clip on disk", path.display())));
    }
    Ok(())
}

// --- caches (M6) ----------------------------------------------------------------------------------

// --- thumbnails (M9) ------------------------------------------------------------------------------

/// The thumbnail of a session for the `replay://` protocol, created on the first request.
pub async fn thumbnail(app: &AppHandle, id: String) -> AppResult<PathBuf> {
    let dir = app_dirs::cache_root()?.join(app_dirs::THUMBS_CACHE_DIR);
    if let Some(p) = thumbs::cached(&dir, &id) {
        return Ok(p);
    }
    let detail = {
        let app = app.clone();
        blocking(move || session(&app, &id)).await?
    };
    let state = app.state::<MediaState>();
    let paths = ffmpeg_paths(app, &state).await?;
    thumbs::create(&paths, &dir, &detail).await
}

/// The hover frame of chunk index `k` of an open preview session, for the `replay://` protocol.
pub async fn hover_frame(app: &AppHandle, id: &str, k: u32) -> AppResult<PathBuf> {
    let session = app
        .state::<PreviewState>()
        .get(id)
        .ok_or_else(|| AppError::NotFound(format!("preview of {id} is not open")))?;
    let dir = app_dirs::cache_root()?.join(app_dirs::THUMBS_CACHE_DIR);
    thumbs::frame(session.paths(), &dir, id, session.dir(), &session.inv, k).await
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CacheSizes {
    #[specta(type = specta_typescript::Number)]
    pub waveform: u64,
    #[specta(type = specta_typescript::Number)]
    pub preview: u64,
    #[specta(type = specta_typescript::Number)]
    pub export: u64,
    #[specta(type = specta_typescript::Number)]
    pub thumbs: u64,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClearResult {
    /// Files or job folders that could not be removed because they are in use.
    pub skipped: u32,
}

/// Total size of the files below `dir`; 0 if it does not exist.
fn dir_size(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(_) => e.metadata().map_or(0, |m| m.len()),
            Err(_) => 0,
        })
        .sum()
}

/// Removes everything below `dir` except the files and folders `keep` returns true for, file by file.
/// Returns the number of files that could not be removed (in use on Windows).
fn remove_contents(dir: &Path, keep: &dyn Fn(&Path) -> bool) -> u32 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut skipped = 0;
    for e in rd.flatten() {
        let path = e.path();
        if keep(&path) {
            continue;
        }
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            skipped += remove_contents(&path, keep);
            let _ = std::fs::remove_dir(&path);
        } else if let Err(err) = std::fs::remove_file(&path) {
            log::info!("could not remove {}: {err}", path.display());
            skipped += 1;
        }
    }
    skipped
}

#[tauri::command]
#[specta::specta]
pub async fn get_cache_sizes() -> AppResult<CacheSizes> {
    let root = app_dirs::cache_root()?;
    blocking(move || {
        Ok(CacheSizes {
            waveform: dir_size(&root.join(app_dirs::WAVEFORM_CACHE_DIR))
                + dir_size(&root.join(app_dirs::LAUGHTER_CACHE_DIR))
                + dir_size(&root.join(app_dirs::SOUNDS_CACHE_DIR)),
            preview: dir_size(&root.join(app_dirs::PREVIEW_CACHE_DIR)),
            export: dir_size(&root.join(app_dirs::EXPORT_CACHE_DIR)),
            thumbs: dir_size(&root.join(app_dirs::THUMBS_CACHE_DIR)),
        })
    })
    .await
}

/// Deletes the waveform, thumbnail, preview and export caches and forgets the loaded analyses. Files of
/// running preview transcodes and exports, and the videos the clip editor needs, are left alone.
#[tauri::command]
#[specta::specta]
pub async fn clear_caches(
    state: State<'_, MediaState>,
    laugh: State<'_, LaughState>,
    preview: State<'_, PreviewState>,
) -> AppResult<ClearResult> {
    let root = app_dirs::cache_root()?;
    let running = state.running_jobs();
    let cache = preview.cache.clone();
    let skipped = blocking(move || {
        let mut skipped = remove_contents(&root.join(app_dirs::WAVEFORM_CACHE_DIR), &|_| false);
        skipped += remove_contents(&root.join(app_dirs::LAUGHTER_CACHE_DIR), &|_| false);
        skipped += remove_contents(&root.join(app_dirs::SOUNDS_CACHE_DIR), &|_| false);
        skipped += remove_contents(&root.join(app_dirs::THUMBS_CACHE_DIR), &|_| false);
        skipped += cache.clear();
        // `tmp` holds the files of running transcodes.
        let tmp = cache.tmp_dir();
        skipped += remove_contents(&cache.root, &|p| p == tmp || cache.is_in_use(p));
        let export = root.join(app_dirs::EXPORT_CACHE_DIR);
        let busy = |p: &Path| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| running.contains(n));
        if let Ok(rd) = std::fs::read_dir(&export) {
            skipped += rd.flatten().filter(|e| busy(&e.path())).count() as u32;
        }
        skipped += remove_contents(&export, &busy);
        Ok(skipped)
    })
    .await?;
    state.clear_loaded();
    laugh.clear_loaded();
    log::info!("caches cleared, {skipped} entries in use");
    Ok(ClearResult { skipped })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn presets_move_from_a_shortcuts_64_bit_id_to_its_appid_once() {
        let mut presets = SpikePresets::from([
            ("17456775015620935680".into(), json!({ "padS": 3.0 })),
            ("730".into(), json!({ "padS": 1.0 })),
        ]);
        assert!(rekey_presets(&mut presets));
        let want =
            SpikePresets::from([("4064472163".into(), json!({ "padS": 3.0 })), ("730".into(), json!({ "padS": 1.0 }))]);
        assert_eq!(presets, want);
        assert!(!rekey_presets(&mut presets));
        assert_eq!(presets, want);
    }

    #[test]
    fn a_preset_of_the_appid_wins_over_the_64_bit_one() {
        let mut presets =
            SpikePresets::from([("17456775015620935680".into(), json!(1)), ("4064472163".into(), json!(2))]);
        rekey_presets(&mut presets);
        assert_eq!(presets, SpikePresets::from([("4064472163".into(), json!(2))]));
    }
}
