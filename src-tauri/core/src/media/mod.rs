//! ffmpeg-based media analysis: the audio waveform, its cache, the loud-part and laughter detectors.

pub mod audio;
pub mod chunks;
pub mod ffmpeg;
pub mod frames;
pub mod laughter;
pub mod listen;
pub mod pyramid;
pub mod spikes;

use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use lru::LruCache;
use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use audio::{BIN_MS, Bin, Gap};
use ffmpeg::{FfmpegPaths, ProgressFn};
use listen::Listen;
use pyramid::{Earlier, FACTOR, Pyramid, Samples};
use spikes::Curves;

use crate::error::{AppError, AppResult};
use crate::steam::recordings::{ReadAt, SessionDetail};
use crate::tracks::TRACK_STREAMS;

/// Analyses kept in memory: the Mix and all Tracks of two Recordings. The timeline draws from all five at once.
const LOADED_CAPACITY: usize = 2 * (1 + TRACK_STREAMS.len());
/// Used when the session has no readable manifest. Steam always writes 3 s segments.
const DEFAULT_SEGMENT_S: f64 = 3.0;
/// A sound, or a bin of it, whose loudest sample is quieter than this, -80 dBFS, is silence: a real
/// microphone's noise is well above it. The frontend has it from the bindings.
pub const SILENT_PEAK: f32 = 1e-4;
/// The share of the bins with sound that are no louder than the reference level, in percent.
const REFERENCE_PERCENTILE: usize = 99;

/// A loaded waveform: the pyramid plus what is needed to describe it.
pub struct Analysis {
    pub pyramid: Pyramid,
    pub gaps: Vec<Gap>,
    pub first: u32,
    pub last: u32,
    /// When the chunks it was made of were listed.
    pub read_at: ReadAt,
    /// The spike curves of the last `(short_ms, baseline_ms)`, so threshold changes skip them.
    curves: Mutex<Option<CachedCurves>>,
    /// See [`WaveformMeta::reference_level`].
    reference_level: OnceLock<f32>,
}

/// `((short_ms, baseline_ms), curves)`.
type CachedCurves = ((u32, u32), Arc<Curves>);

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LevelInfo {
    pub bins: u32,
    pub bin_ms: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WaveformMeta {
    pub bin_ms: u16,
    pub levels: Vec<LevelInfo>,
    /// The chunk its time 0 is the start of: a later one once footage was trimmed.
    pub first_chunk: u32,
    #[specta(type = specta_typescript::Number)]
    pub duration_s: f64,
    /// Missing chunks, drawn hatched.
    pub gaps: Vec<Gap>,
    /// The loudest sample of all, 1 being full scale.
    #[specta(type = specta_typescript::Number)]
    pub peak: f32,
    /// The level that nearly all of the sound stays below, silence left out: what a Track's lane is
    /// scaled to. 0 without any sound.
    #[specta(type = specta_typescript::Number)]
    pub reference_level: f32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// 0..1
    #[specta(type = specta_typescript::Number)]
    pub fraction: f64,
}

impl Analysis {
    pub fn new(pyramid: Pyramid, gaps: Vec<Gap>, first: u32, last: u32, read_at: ReadAt) -> Self {
        Self { pyramid, gaps, first, last, read_at, curves: Mutex::new(None), reference_level: OnceLock::new() }
    }

    /// Flat `[min, max, rms]*` for `count` bins of `level` from `start`, for a layout whose time 0 is
    /// `first_chunk`. An analysis of a Recording trimmed since has other bins there: an error.
    pub fn bins(&self, first_chunk: u32, level: usize, start: usize, count: usize) -> AppResult<Samples> {
        if first_chunk != self.first {
            return Err(AppError::NotFound("the Recording was trimmed since this waveform was made".into()));
        }
        self.pyramid.slice(level, start, count)
    }

    /// The spike curves for these windows, computed once per key. Blocking.
    pub fn curves_for(&self, short_ms: u32, baseline_s: f32) -> Arc<Curves> {
        let key = (short_ms, (baseline_s * 1000.0).round() as u32);
        let mut cached = self.curves.lock().expect("curves lock");
        if let Some((k, c)) = cached.as_ref()
            && *k == key
        {
            return c.clone();
        }
        let c = Arc::new(spikes::curves(self.pyramid.level0(), short_ms, baseline_s));
        *cached = Some((key, c.clone()));
        c
    }

    /// The cached curves, if any.
    pub fn cached_curves(&self) -> Option<Arc<Curves>> {
        self.curves.lock().expect("curves lock").as_ref().map(|(_, c)| c.clone())
    }

    /// The loudest sample. The top level has the extremes of all bins below it.
    fn peak(&self) -> f32 {
        let top = self.pyramid.levels.last().expect("a pyramid has a level");
        top.iter().fold(0.0, |peak, [min, max, _]| peak.max(-min).max(*max))
    }

    /// The [`REFERENCE_PERCENTILE`]th percentile of the peaks of the bins with sound, worked out once.
    fn reference_level(&self) -> f32 {
        *self.reference_level.get_or_init(|| {
            let bins = self.pyramid.level0().iter();
            let mut peaks: Vec<f32> =
                bins.map(|&[min, max, _]| max.max(-min)).filter(|&peak| peak >= SILENT_PEAK).collect();
            if peaks.is_empty() {
                return 0.0;
            }
            // The nearest rank: the smallest peak that this share of them doesn't exceed.
            let at = (peaks.len() * REFERENCE_PERCENTILE).div_ceil(100) - 1;
            *peaks.select_nth_unstable_by(at, f32::total_cmp).1
        })
    }

    pub fn meta(&self) -> WaveformMeta {
        let mut bin_ms = u32::from(BIN_MS);
        let levels = self
            .pyramid
            .levels
            .iter()
            .map(|l| {
                let info = LevelInfo { bins: l.len() as u32, bin_ms };
                bin_ms *= FACTOR as u32;
                info
            })
            .collect();
        WaveformMeta {
            bin_ms: BIN_MS,
            levels,
            first_chunk: self.first,
            duration_s: self.pyramid.level0().len() as f64 * f64::from(BIN_MS) / 1000.0,
            gaps: self.gaps.clone(),
            peak: self.peak(),
            reference_level: self.reference_level(),
        }
    }
}

/// Shared state of the media commands.
pub struct MediaState {
    ffmpeg: Mutex<Option<FfmpegPaths>>,
    loaded: Mutex<LruCache<String, Arc<Analysis>>>,
    jobs: Mutex<HashMap<String, CancellationToken>>,
}

impl Default for MediaState {
    fn default() -> Self {
        Self {
            ffmpeg: Mutex::new(None),
            loaded: Mutex::new(LruCache::new(NonZeroUsize::new(LOADED_CAPACITY).expect("non-zero"))),
            jobs: Mutex::new(HashMap::new()),
        }
    }
}

/// Removes the job from the registry when the job ends, however it ends.
pub struct JobGuard<'a> {
    state: &'a MediaState,
    id: String,
    pub token: CancellationToken,
}

impl Drop for JobGuard<'_> {
    fn drop(&mut self) {
        self.state.jobs.lock().expect("jobs lock").remove(&self.id);
    }
}

impl MediaState {
    pub fn cached_ffmpeg(&self) -> Option<FfmpegPaths> {
        self.ffmpeg.lock().expect("ffmpeg lock").clone()
    }

    pub fn set_ffmpeg(&self, paths: Option<FfmpegPaths>) {
        *self.ffmpeg.lock().expect("ffmpeg lock") = paths;
    }

    /// The loaded analysis, if it still matches the chunk range on disk, as listed at the time given with it.
    /// One that a later list shows to be outdated is forgotten.
    pub fn get(&self, id: &str, listed: Option<((u32, u32), ReadAt)>) -> Option<Arc<Analysis>> {
        let mut loaded = self.loaded.lock().expect("loaded lock");
        let a = loaded.get(id)?.clone();
        match listed {
            Some((range, read_at)) if range != (a.first, a.last) => {
                if read_at > a.read_at {
                    loaded.pop(id);
                }
                None
            }
            _ => Some(a),
        }
    }

    /// Keeps `a`, unless there is one of a later list of chunks already: an analysis can end after a later one.
    pub fn put(&self, id: &str, a: Arc<Analysis>) {
        let mut loaded = self.loaded.lock().expect("loaded lock");
        if loaded.peek(id).is_none_or(|there| there.read_at <= a.read_at) {
            loaded.put(id.to_owned(), a);
        }
    }

    /// Forgets every loaded analysis (after the disk cache was cleared).
    pub fn clear_loaded(&self) {
        self.loaded.lock().expect("loaded lock").clear();
    }

    /// Ids of the jobs that are running now.
    pub fn running_jobs(&self) -> HashSet<String> {
        self.jobs.lock().expect("jobs lock").keys().cloned().collect()
    }

    pub fn start_job(&self, id: &str) -> JobGuard<'_> {
        let token = CancellationToken::new();
        let previous = self.jobs.lock().expect("jobs lock").insert(id.to_owned(), token.clone());
        if let Some(p) = previous {
            p.cancel();
        }
        JobGuard { state: self, id: id.to_owned(), token }
    }

    /// Returns `false` if no such job is running (it may have just finished).
    pub fn cancel_job(&self, id: &str) -> bool {
        match self.jobs.lock().expect("jobs lock").get(id) {
            Some(t) => {
                t.cancel();
                true
            }
            None => false,
        }
    }
}

pub fn segment_s(detail: &SessionDetail) -> f64 {
    detail.mpd.as_ref().map_or(DEFAULT_SEGMENT_S, |m| m.segment_duration_s)
}

/// Length of the session's chunk range in video time (what the waveform covers), rounded to
/// 0.01 s ([`round_s`]). The one length every command and the signals work with.
pub fn duration_s(detail: &SessionDetail) -> f64 {
    let c = &detail.chunks;
    if c.count == 0 { 0.0 } else { round_s(f64::from(c.last - c.first + 1) * segment_s(detail)) }
}

/// `seconds` rounded to 0.01 s, the precision of the times the CLI reports.
pub fn round_s(seconds: f64) -> f64 {
    (seconds * 100.0).round() / 100.0
}

pub fn cache_file(cache_dir: &Path, detail: &SessionDetail, listen: Listen) -> PathBuf {
    pyramid::cache_path(cache_dir, &listen.cache_id(&detail.summary.id), detail.chunks.first, detail.chunks.last)
}

fn finish(detail: &SessionDetail, level0: Vec<Bin>, gaps: Vec<Gap>) -> Analysis {
    Analysis::new(Pyramid::build(level0), gaps, detail.chunks.first, detail.chunks.last, detail.read_at)
}

/// Loads the analysis of `listen` from the disk cache. Blocking.
pub fn load_cached(cache_dir: &Path, detail: &SessionDetail, listen: Listen) -> Option<Analysis> {
    if detail.chunks.count == 0 {
        return None;
    }
    let level0 = pyramid::load(&cache_file(cache_dir, detail, listen))?;
    let seg = segment_s(detail);
    if level0.len() != audio::total_bins(&detail.chunks, seg) {
        return None;
    }
    // Gaps are not stored in the file; the inventory gives them again.
    let gaps = audio::gaps(&audio::plan_runs(&detail.summary.dir, &detail.chunks, listen), &detail.chunks, seg);
    Some(finish(detail, level0, gaps))
}

/// How much before the end of footage that was analysed earlier is analysed again: the last sound of a
/// chunk can be in the next one.
const SEAM_S: f64 = 0.5;

/// The waveform of `listen`, a sound of one stream: what the cache has of an earlier chunk range, and the rest decoded.
/// Writes the cache once it is complete.
pub async fn analyze(
    paths: &FfmpegPaths,
    cache_dir: &Path,
    detail: &SessionDetail,
    listen: Listen,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Analysis> {
    let (dir, inv, seg) = (&detail.summary.dir, &detail.chunks, segment_s(detail));
    let path = cache_file(cache_dir, detail, listen);
    let total = audio::total_bins(inv, seg);
    let known = Earlier::beside(&path).and_then(|e| {
        let trimmed = (f64::from(inv.first - e.first) * seg * audio::BINS_PER_S).round() as usize;
        let mut bins = pyramid::load(&e.path)?.get(trimmed..)?.to_vec();
        if e.last < inv.last {
            bins.truncate(bins.len().saturating_sub((SEAM_S * audio::BINS_PER_S) as usize));
        }
        bins.truncate(total);
        Some((bins, e.last))
    });
    let level0 = match known {
        Some((bins, _)) if bins.len() == total => bins,
        known => {
            let (mut bins, from) = known.unwrap_or((Vec::new(), inv.first));
            if from > inv.first {
                log::info!("waveform of {}, {listen:?}: only chunks {from}–{} are new", detail.summary.id, inv.last);
            }
            let new = audio::extract(paths, dir, inv, seg, listen, from, on_progress, cancel).await?;
            bins.extend_from_slice(&new[bins.len()..]);
            bins
        }
    };
    let gaps = audio::gaps(&audio::plan_runs(dir, inv, listen), inv, seg);
    save_and_build(path, level0, gaps, (inv.first, inv.last), detail.read_at).await
}

/// Writes level 0 to the cache at `path` and builds the analysis, off the async runtime.
async fn save_and_build(
    path: PathBuf,
    level0: Vec<Bin>,
    gaps: Vec<Gap>,
    (first, last): (u32, u32),
    read_at: ReadAt,
) -> AppResult<Analysis> {
    tokio::task::spawn_blocking(move || {
        if let Err(e) = pyramid::save_read_at(&path, &level0, read_at) {
            log::warn!("could not write waveform cache: {}", e.full());
        }
        Analysis::new(Pyramid::build(level0), gaps, first, last, read_at)
    })
    .await
    .map_err(|e| AppError::Io(format!("background task failed: {e}").into()))
}

/// Where the waveform of the Clip file at `clip` is cached: named after the file's path, size and
/// modification time (like the Clip's H.264 proxy), so a replaced file gets a new cache file.
/// `None` when the file can't be read.
pub fn clip_cache_file(cache_dir: &Path, clip: &Path) -> Option<PathBuf> {
    let meta = std::fs::metadata(clip).ok()?;
    let secs = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let key = format!("clip|{}|{}|{secs}", clip.display(), meta.len());
    Some(pyramid::cache_path(cache_dir, &key, 0, 0))
}

/// Loads a Clip's waveform from the disk cache. Blocking.
pub fn load_cached_clip(cache_dir: &Path, clip: &Path) -> Option<Analysis> {
    load_clip_cache_file(&clip_cache_file(cache_dir, clip)?)
}

/// Loads a Clip's waveform from its cache file (`clip_cache_file`). Blocking.
pub fn load_clip_cache_file(cache_file: &Path) -> Option<Analysis> {
    let level0 = pyramid::load(cache_file)?;
    Some(Analysis::new(Pyramid::build(level0), Vec::new(), 0, 0, ReadAt::now()))
}

/// Decodes the audio of one Clip file, builds the pyramid and writes the cache. A Highlight Clip
/// is its exported file, so its Segments come back to back, as in its video.
pub async fn analyze_clip(
    paths: &FfmpegPaths,
    cache_dir: &Path,
    clip: &Path,
    on_progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Analysis> {
    let path = clip_cache_file(cache_dir, clip)
        .ok_or_else(|| AppError::NotFound(format!("cannot read {}", clip.display())))?;
    let level0 = audio::extract_file(paths, clip, on_progress, cancel).await?;
    save_and_build(path, level0, Vec::new(), (0, 0), ReadAt::now()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::steam::recordings::inventory;
    use std::time::Instant;

    /// Manual check on a real recording: `STEAMREPLAY_SESSION_DIR=<bg folder> cargo test --release
    /// real_session -- --ignored --nocapture`. Prints timings and the top spikes for listening.
    #[test]
    fn bins_are_refused_to_a_layout_of_another_first_chunk() {
        let a = Analysis::new(Pyramid::build(vec![[-0.5, 0.5, 0.25]; 100]), Vec::new(), 3, 4, ReadAt::now());
        assert_eq!(a.bins(3, 0, 0, 1).unwrap().0, [-0.5, 0.5, 0.25]);
        for other in [1, 4] {
            assert!(matches!(a.bins(other, 0, 0, 1), Err(AppError::NotFound(_))), "{other}");
        }
    }

    #[test]
    fn curves_cached_per_key() {
        let level0: Vec<Bin> = (0..5000).map(|i| [-0.1, 0.1, 0.01 + (i % 100) as f32 * 1e-4]).collect();
        let a = Analysis::new(Pyramid::build(level0), Vec::new(), 1, 10, ReadAt::now());
        assert!(a.cached_curves().is_none());
        let c1 = a.curves_for(250, 30.0);
        assert!(Arc::ptr_eq(&c1, &a.curves_for(250, 30.0)));
        let c2 = a.curves_for(250, 60.0);
        assert!(!Arc::ptr_eq(&c1, &c2));
        assert!(Arc::ptr_eq(&c2, &a.cached_curves().unwrap()));
        assert_eq!(*c1, spikes::curves(a.pyramid.level0(), 250, 30.0));
    }

    #[test]
    fn the_layout_says_how_loud_the_loudest_sample_is() {
        let peak =
            |level0: Vec<Bin>| Analysis::new(Pyramid::build(level0), Vec::new(), 1, 1, ReadAt::now()).meta().peak;
        let mut bins = vec![[-0.01, 0.02, 0.01]; 9000];
        assert_eq!(peak(bins.clone()), 0.02);
        bins[7777] = [-0.5, 0.1, 0.2];
        assert_eq!(peak(bins), 0.5);
        assert_eq!(peak(vec![[0.0; 3]; 9000]), 0.0);
        assert_eq!(peak(Vec::new()), 0.0);
    }

    #[test]
    fn two_recordings_with_all_their_tracks_stay_in_memory() {
        let state = MediaState::default();
        let sounds = [Listen::Mix, Listen::Game, Listen::Mic, Listen::Voice, Listen::Other];
        let ids: Vec<_> = ["a", "b"].iter().flat_map(|id| sounds.map(|s| s.cache_id(id).into_owned())).collect();
        for id in &ids {
            state.put(id, Arc::new(Analysis::new(Pyramid::build(Vec::new()), Vec::new(), 1, 1, ReadAt::now())));
        }
        let gone: Vec<_> = ids.iter().filter(|id| state.get(id, None).is_none()).collect();
        assert!(gone.is_empty(), "{gone:?}");
    }

    #[test]
    fn an_older_analysis_that_ends_late_replaces_no_newer_one() {
        let state = MediaState::default();
        let listed: Vec<ReadAt> = (0..6).map(|_| ReadAt::now()).collect();
        let put = |first, last, at: usize| {
            let a = Analysis::new(Pyramid::build(Vec::new()), Vec::new(), first, last, listed[at]);
            state.put("x", Arc::new(a));
            state.get("x", None).map(|a| (a.first, a.last))
        };
        assert_eq!(put(1, 10, 0), Some((1, 10)));
        assert_eq!(put(1, 12, 2), Some((1, 12)), "grown");
        assert_eq!(put(1, 11, 1), Some((1, 12)));
        assert_eq!(put(3, 12, 3), Some((3, 12)), "trimmed");
        assert_eq!(put(1, 12, 2), Some((3, 12)));
        assert_eq!(put(3, 11, 4), Some((3, 11)), "lost its end");
        assert_eq!(put(3, 12, 3), Some((3, 11)));
        // One that starts late with an earlier list of chunks doesn't throw it out either.
        assert!(state.get("x", Some(((3, 12), listed[3]))).is_none());
        assert!(state.get("x", Some(((3, 11), listed[4]))).is_some());
        assert!(state.get("x", Some(((3, 13), listed[5]))).is_none());
        assert!(state.get("x", None).is_none(), "outdated");
    }

    /// 32-bit float mono WAV.
    fn write_wav(path: &Path, samples: &[f32], rate: u32) {
        let data_len = (samples.len() * 4) as u32;
        let mut out = Vec::with_capacity(44 + data_len as usize);
        out.extend(b"RIFF");
        out.extend((36 + data_len).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16u32.to_le_bytes());
        out.extend(3u16.to_le_bytes()); // IEEE float
        out.extend(1u16.to_le_bytes()); // mono
        out.extend(rate.to_le_bytes());
        out.extend((rate * 4).to_le_bytes());
        out.extend(4u16.to_le_bytes());
        out.extend(32u16.to_le_bytes());
        out.extend(b"data");
        out.extend(data_len.to_le_bytes());
        for s in samples {
            out.extend(s.to_le_bytes());
        }
        std::fs::write(path, out).unwrap();
    }

    /// M14 experiment input: `STEAMREPLAY_SESSION_DIR=<bg folder> cargo test --release dump_experiment --
    /// --ignored --nocapture` writes `experiments/moments/data/<stem>/{audio.wav,baseline.json}`.
    /// 16 kHz mono, sample 0 = video time 0, placed exactly like the waveform.
    #[tokio::test]
    #[ignore]
    async fn dump_experiment() {
        const RATE: u32 = 16_000;
        let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
            eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
            return;
        };
        let dir = PathBuf::from(dir);
        // <account>/gamerecordings/video/<folder>: the id `list_sessions` gives a background recording.
        let name = |p: &Path| p.file_name().unwrap().to_string_lossy().into_owned();
        let id = format!("{}/bg/{}", name(dir.ancestors().nth(3).unwrap()), name(&dir));
        let out = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../experiments/moments/data")
            .join(crate::steam::recordings::file_stem(&id));
        std::fs::create_dir_all(&out).unwrap();
        let (inv, _) = inventory(&dir).unwrap();
        let paths = ffmpeg::locate(None).unwrap();
        let cancel = CancellationToken::new();

        let t = Instant::now();
        let samples = audio::extract_samples(&paths, &dir, &inv, DEFAULT_SEGMENT_S, RATE, &cancel).await.unwrap();
        let t_samples = t.elapsed();
        write_wav(&out.join("audio.wav"), &samples, RATE);
        let level0 =
            audio::extract(&paths, &dir, &inv, DEFAULT_SEGMENT_S, Listen::Mix, inv.first, Arc::new(|_| {}), &cancel)
                .await
                .unwrap();

        // Alignment check: the first audible sample and bin must agree to within a bin.
        let first_sample = samples.iter().position(|s| s.abs() > 1e-3).unwrap_or(0) as f64 / f64::from(RATE);
        let first_bin = level0.iter().position(|b| b[1].max(-b[0]) > 1e-3).unwrap_or(0) as f64 / audio::BINS_PER_S;
        assert!((first_sample - first_bin).abs() <= 0.011, "sample {first_sample} s vs bin {first_bin} s");

        let default = spikes::SpikeParams::default();
        let loose = spikes::SpikeParams { threshold_db: 6.0, max_results: 1000, ..default.clone() };
        let baseline = serde_json::json!({
            "id": id,
            "durationS": samples.len() as f64 / f64::from(RATE),
            "default": spikes::detect(&level0, &default),
            "loose": spikes::detect(&level0, &loose),
        });
        std::fs::write(out.join("baseline.json"), serde_json::to_vec_pretty(&baseline).unwrap()).unwrap();
        eprintln!(
            "{id}: {} samples ({:.0} s) in {t_samples:?}; first sound at {first_sample:.3} s (bins: {first_bin:.2} s) → {}",
            samples.len(),
            samples.len() as f64 / f64::from(RATE),
            out.display()
        );
    }

    #[tokio::test]
    #[ignore]
    async fn real_session() {
        let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
            eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
            return;
        };
        let dir = PathBuf::from(dir);
        let (inv, _) = inventory(&dir).unwrap();
        let paths = ffmpeg::locate(None).unwrap();
        let t = Instant::now();
        let level0 = audio::extract(
            &paths,
            &dir,
            &inv,
            3.0,
            Listen::Mix,
            inv.first,
            Arc::new(|_| {}),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        let gaps = audio::gaps(&audio::plan_runs(&dir, &inv, Listen::Mix), &inv, 3.0);
        let t_extract = t.elapsed();
        let t = Instant::now();
        let p = Pyramid::build(level0);
        let t_pyramid = t.elapsed();
        let t = Instant::now();
        let found = spikes::detect(p.level0(), &spikes::SpikeParams::default());
        let t_spikes = t.elapsed();
        // M6: the two stages separately, for live tuning.
        let def = spikes::SpikeParams::default();
        for baseline_s in [5.0, 30.0, 120.0] {
            let t = Instant::now();
            let c = spikes::curves(p.level0(), def.short_ms, baseline_s);
            let t_curves = t.elapsed();
            let t = Instant::now();
            let n = spikes::regions(&c, &def).len();
            eprintln!("baseline {baseline_s} s: curves {t_curves:?}, regions {:?} ({n} spikes)", t.elapsed());
        }
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("x.bin");
        pyramid::save(&path, p.level0()).unwrap();
        let t = Instant::now();
        let reloaded = Pyramid::build(pyramid::load(&path).unwrap());
        let t_reload = t.elapsed();
        assert_eq!(reloaded, p);
        let lead = p.level0().iter().take_while(|b| b[2] == 0.0).count();
        eprintln!(
            "{} bins, {} gaps, {lead} silent bins at the start; extract {t_extract:?}, pyramid {t_pyramid:?}, \
             spikes {t_spikes:?}, cache reload {t_reload:?}; {} spikes",
            p.level0().len(),
            gaps.len(),
            found.len()
        );
        for (i, s) in found.iter().take(15).enumerate() {
            eprintln!(
                "#{:<2} {:>8.1}–{:>8.1} s  peak {:>8.1} s  +{:.1} dB  score {:.1}",
                i + 1,
                s.start_s,
                s.end_s,
                s.peak_s,
                s.peak_excess_db,
                s.score
            );
        }
    }
}
