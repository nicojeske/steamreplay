//! Test setup for driving the CLI through `run`: temp data and cache folders, no Steam roots,
//! a fixed "now", and optionally a fake recordings tree that `settings.json` points at.
//! Each test file includes this with `mod common;`.
//!
//! CLI tests assert only on the exit code, the stdout and stderr JSON and the files on disk, so
//! the store and the commands can be reshaped without rewriting them. Highlights files a test
//! needs up front are written with core's types by [`TestEnv::place_records`].
#![allow(dead_code)]

pub mod fireshare;

use std::fs;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use serde_json::{Map, Value};
use steamreplay_cli::{Env, run};
use steamreplay_core::media::laughter::sounds;
use steamreplay_core::media::listen::Listen;
use tempfile::TempDir;

/// "Now" in every test: a Tuesday noon, a few days after the fake recordings.
pub const NOW: &str = "2026-10-20T12:00:00+02:00";

/// Id of the main background recording in [`TestEnv::with_recordings`] (62 min, 2 markers, "Make Way").
pub const MAIN_ID: &str = "custom/bg/bg_1445790_20261015_210120";
/// A pruned background recording (game without a name, 9 s).
pub const PRUNED_ID: &str = "custom/bg/bg_1623730_20261010_164846";
/// A background recording folder without chunks (0 s).
pub const EMPTY_ID: &str = "custom/bg/bg_1623730_20261016_100000";
/// A Steam-saved clip (6 s).
pub const CLIP_ID: &str = "custom/clip/clip_1478500_20260913_011121";

pub struct TestEnv {
    dir: TempDir,
    pub env: Env,
}

/// What one CLI call produced.
#[derive(Debug)]
pub struct Ran {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Ran {
    /// The result JSON. Panics unless the call succeeded quietly.
    pub fn ok(&self) -> Value {
        assert_eq!(self.code, 0, "exit code; stderr: {}", self.stderr);
        assert_eq!(self.stderr, "", "stderr on success");
        serde_json::from_str(&self.stdout).unwrap_or_else(|e| panic!("stdout is not JSON ({e}): {}", self.stdout))
    }

    /// The `{kind, message}` error JSON. Panics unless the call failed with `code` and empty stdout.
    pub fn err(&self, code: i32) -> Value {
        assert_eq!(self.code, code, "exit code; stdout: {} stderr: {}", self.stdout, self.stderr);
        assert_eq!(self.stdout, "", "stdout on error");
        serde_json::from_str(&self.stderr).unwrap_or_else(|e| panic!("stderr is not JSON ({e}): {}", self.stderr))
    }
}

impl TestEnv {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let env = Env {
            data_dir: dir.path().join("data"),
            cache_root: dir.path().join("cache"),
            steam_candidates: Vec::new(),
            nightcap_pointer: None,
            now: DateTime::parse_from_rfc3339(NOW).unwrap(),
            zone: |utc| utc,
            fireshare_timeout: std::time::Duration::from_secs(20),
        };
        Self { dir, env }
    }

    /// A new env with the fake recordings tree as the recordings folder override.
    pub fn with_recordings() -> Self {
        let t = Self::new();
        let root = t.recordings_root();
        build_recordings_tree(&root);
        t.set_setting("recordingsRootOverride", Value::String(root.to_string_lossy().into_owned()));
        t
    }

    /// Rewrites the segment duration (microseconds, as in the MPD) of the `MAIN_ID` recording.
    pub fn set_segment_duration(&self, id: &str, micros: &str) {
        assert_eq!(id, MAIN_ID, "only the main recording's MPD is rewritten");
        let mpd = self.recordings_root().join("video/bg_1445790_20261015_210120/session.mpd");
        let text = fs::read_to_string(&mpd).unwrap();
        write_manifest(&mpd, &text.replace("duration=\"3000000\"", &format!("duration=\"{micros}\"")));
    }

    /// Makes the ASR and VAD files unfindable for this env, even on a machine that has them:
    /// the `asrModelsDir` setting points at an empty folder, which is then the only place looked in.
    pub fn hide_asr_models(&self) {
        let empty = self.scratch().join("no-asr-models");
        fs::create_dir_all(&empty).unwrap();
        self.set_setting("asrModelsDir", Value::String(empty.to_string_lossy().into_owned()));
    }

    /// Makes the bundled mn10 model unfindable for this env, even on a machine that has it: the
    /// `modelsDir` setting points at an empty folder, which is then the only place looked in.
    pub fn hide_models(&self) {
        let empty = self.scratch().join("no-models");
        fs::create_dir_all(&empty).unwrap();
        self.set_setting("modelsDir", Value::String(empty.to_string_lossy().into_owned()));
    }

    /// Removes both streams' files of chunks `numbers` of the `MAIN_ID` recording: footage that
    /// is gone from the middle (a gap) or the end (a shorter recording).
    pub fn remove_chunks(&self, numbers: std::ops::RangeInclusive<u32>) {
        let dir = self.recordings_root().join("video/bg_1445790_20261015_210120");
        for n in numbers {
            for stream in [0, 1] {
                fs::remove_file(dir.join(format!("chunk-stream{stream}-{n:05}.m4s"))).unwrap();
            }
        }
    }

    /// Recording `id`'s detail as core finds it.
    pub fn detail(&self, id: &str) -> steamreplay_core::steam::recordings::SessionDetail {
        use steamreplay_core::app;
        use steamreplay_core::steam::{locate, recordings};
        let settings = app::Settings::read(&self.env.data_dir).unwrap();
        let found = locate::discover(
            &self.env.steam_candidates,
            self.env.nightcap_pointer.as_deref(),
            settings.recordings_root_override.as_deref(),
        );
        recordings::get_session(&found.accounts, &Default::default(), id, self.env.zone).unwrap()
    }

    /// Writes the highlights file of `MAIN_ID` through core's types, so tests can have kept and
    /// ignored records (there is no CLI command that makes them).
    pub fn place_records(&self, records: Vec<steamreplay_core::highlights::HighlightRecord>) {
        use steamreplay_core::highlights::{self, HighlightsFile};
        let path = highlights::path(&self.env.data_dir, MAIN_ID);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let file = HighlightsFile { records, ..Default::default() };
        fs::write(path, serde_json::to_string_pretty(&file).unwrap()).unwrap();
    }

    /// Scratch folder for anything else a test needs (outside the data and cache folders).
    pub fn scratch(&self) -> &Path {
        self.dir.path()
    }

    /// Where [`Self::with_recordings`] puts the fake tree.
    pub fn recordings_root(&self) -> PathBuf {
        self.dir.path().join("gamerecordings")
    }

    pub fn settings_file(&self) -> PathBuf {
        self.env.data_dir.join("settings.json")
    }

    /// Sets one key in the app's `settings.json`, keeping the others.
    pub fn set_setting(&self, key: &str, value: Value) {
        let path = self.settings_file();
        let mut map: Map<String, Value> =
            fs::read_to_string(&path).ok().map(|s| serde_json::from_str(&s).unwrap()).unwrap_or_default();
        map.insert(key.to_owned(), value);
        fs::create_dir_all(&self.env.data_dir).unwrap();
        fs::write(path, serde_json::to_string_pretty(&map).unwrap()).unwrap();
    }

    pub fn run(&self, args: &[&str]) -> Ran {
        self.run_with_stdin(args, "")
    }

    /// `args` without the program name.
    pub fn run_with_stdin(&self, args: &[&str], stdin: &str) -> Ran {
        let argv = std::iter::once("steamreplay-cli").chain(args.iter().copied()).map(Into::into);
        let out = run(argv, &mut stdin.as_bytes(), &self.env);
        Ran { code: out.exit_code, stdout: out.stdout, stderr: out.stderr }
    }
}

impl TestEnv {
    /// Runs one CLI call on its own thread, as another process would, against this env's folders.
    pub fn spawn(&self, args: &[&str]) -> std::thread::JoinHandle<Ran> {
        let env = self.env.clone();
        let argv: Vec<std::ffi::OsString> =
            std::iter::once("steamreplay-cli").chain(args.iter().copied()).map(Into::into).collect();
        std::thread::spawn(move || {
            let out = run(argv, &mut "".as_bytes(), &env);
            Ran { code: out.exit_code, stdout: out.stdout, stderr: out.stderr }
        })
    }

    /// Takes recording `id`'s cache lock, as a process making its caches does; dropping the file
    /// frees it.
    pub fn hold_cache_lock(&self, id: &str) -> fs::File {
        let f = self.open_cache_lock(id);
        f.lock().unwrap();
        f
    }

    /// Recording `id`'s cache lock file, created if missing but not locked: what a killed
    /// process leaves behind.
    pub fn open_cache_lock(&self, id: &str) -> fs::File {
        let path = steamreplay_core::app::cache_lock_path(&self.env.cache_root, id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).unwrap()
    }
}

/// The call's result once it has finished; panics if it still runs after `secs` seconds.
pub fn join_within(call: std::thread::JoinHandle<Ran>, secs: u64) -> Ran {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    while !call.is_finished() {
        assert!(std::time::Instant::now() < deadline, "the call still runs after {secs} s");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    call.join().unwrap()
}

impl TestEnv {
    /// Writes a waveform and/or laughter cache for recording `id` through core's save functions,
    /// the same files the app reads. Returns their paths (waveform, laughter).
    pub fn place_caches(&self, id: &str, waveform: bool, laughter: bool) -> (PathBuf, PathBuf) {
        use steamreplay_core::app;
        use steamreplay_core::media::{self, audio, laughter as laugh, pyramid};
        let detail = self.detail(id);
        let seg = media::segment_s(&detail);
        let (first, last) = (detail.chunks.first, detail.chunks.last);
        let w = pyramid::cache_path(&self.env.cache_root.join(app::WAVEFORM_CACHE_DIR), id, first, last);
        let l = laugh::cache_path(&self.env.cache_root.join(app::LAUGHTER_CACHE_DIR), id, first, last);
        if waveform {
            pyramid::save(&w, &vec![[0.0; 3]; audio::total_bins(&detail.chunks, seg)]).unwrap();
        }
        if laughter {
            laugh::save(&l, &vec![0.0; media::duration_s(&detail) as usize]).unwrap();
        }
        (w, l)
    }
}

impl TestEnv {
    /// Writes the sounds cache (shout and crash curves) of recording `id` through core's save
    /// function, as long as the recording. `last_delta` shifts the chunk range's end the file is
    /// keyed by (0 = the current range); `damage` writes a file core refuses to load.
    pub fn place_sounds_as(&self, id: &str, last_delta: i32, damage: Option<sounds::Damage>) -> PathBuf {
        use steamreplay_core::{app, media};
        let detail = self.detail(id);
        let n = media::duration_s(&detail) as usize;
        let curves = sounds::Sounds { shout: vec![0.0; n], crash: vec![0.0; n] };
        let last = detail.chunks.last.checked_add_signed(last_delta).unwrap();
        let path = sounds::cache_path(&self.env.cache_root.join(app::SOUNDS_CACHE_DIR), id, detail.chunks.first, last);
        match damage {
            Some(d) => sounds::save_damaged(&path, &curves, d).unwrap(),
            None => sounds::save(&path, &curves).unwrap(),
        }
        path
    }

    pub fn place_sounds(&self, id: &str) -> PathBuf {
        self.place_sounds_as(id, 0, None)
    }
}

/// Crafted per-second curves of a recording, one value per second of its length: the sound level
/// (dB) the waveform cache gets, and the laugh, shout and crash probabilities.
pub struct Curves {
    pub level_db: Vec<f32>,
    pub laugh: Vec<f32>,
    pub shout: Vec<f32>,
    pub crash: Vec<f32>,
}

/// The steady sound level of [`TestEnv::quiet_curves`]: not digital silence, so it is a baseline.
pub const QUIET_DB: f32 = -40.0;

impl TestEnv {
    /// Curves for recording `id`: a steady [`QUIET_DB`] and no laugh, shout or crash.
    pub fn quiet_curves(&self, id: &str) -> Curves {
        use steamreplay_core::media;
        let n = media::duration_s(&self.detail(id)) as usize;
        Curves { level_db: vec![QUIET_DB; n], laugh: vec![0.0; n], shout: vec![0.0; n], crash: vec![0.0; n] }
    }

    /// Writes the waveform, laughter and sounds caches of recording `id` from `c` through core's
    /// save functions.
    pub fn place_curves(&self, id: &str, c: &Curves) {
        use steamreplay_core::app;
        use steamreplay_core::media::{self, audio, laughter as laugh, pyramid};
        let detail = self.detail(id);
        let (first, last) = (detail.chunks.first, detail.chunks.last);
        let bins_per_s = audio::BINS_PER_S as usize;
        let bin = |db: f32| {
            let r = 10f32.powf(db / 20.0);
            [-r * 1.4, r * 1.4, r]
        };
        let mut level0: Vec<[f32; 3]> =
            c.level_db.iter().flat_map(|&db| std::iter::repeat_n(bin(db), bins_per_s)).collect();
        // A fraction of a second at the end keeps the last second's level.
        level0.resize(audio::total_bins(&detail.chunks, media::segment_s(&detail)), bin(QUIET_DB));
        let root = &self.env.cache_root;
        pyramid::save(&pyramid::cache_path(&root.join(app::WAVEFORM_CACHE_DIR), id, first, last), &level0).unwrap();
        laugh::save(&laugh::cache_file(&root.join(app::LAUGHTER_CACHE_DIR), &detail), &c.laugh).unwrap();
        let s = sounds::Sounds { shout: c.shout.clone(), crash: c.crash.clone() };
        sounds::save(&sounds::cache_file(&root.join(app::SOUNDS_CACHE_DIR), &detail), &s).unwrap();
        // With separate Tracks the crash curve is the Mix's, from a pass of its own.
        if detail.separate_tracks {
            self.place_mix_curves(id, c);
        }
    }

    /// Writes the laughter and sounds caches made from the Mix of recording `id` from `c`.
    pub fn place_mix_curves(&self, id: &str, c: &Curves) {
        use steamreplay_core::app;
        use steamreplay_core::media::laughter::{self as laugh};
        let detail = self.detail(id);
        let (first, last) = (detail.chunks.first, detail.chunks.last);
        let root = &self.env.cache_root;
        laugh::save(&laugh::cache_path(&root.join(app::LAUGHTER_CACHE_DIR), id, first, last), &c.laugh).unwrap();
        let s = sounds::Sounds { shout: c.shout.clone(), crash: c.crash.clone() };
        sounds::save(&sounds::cache_path(&root.join(app::SOUNDS_CACHE_DIR), id, first, last), &s).unwrap();
    }

    /// Quiet waveform, laughter and sounds caches for recording `id` (see [`Self::quiet_curves`]).
    pub fn place_quiet(&self, id: &str) {
        self.place_curves(id, &self.quiet_curves(id));
    }
}

impl TestEnv {
    /// Writes a transcript cache for recording `id` through core's save function: four 4 s
    /// segments at 0, 10, 20 and 30 s with two words each. With separate Tracks they are the Mic's, and
    /// Voice has none. Returns its path.
    pub fn place_transcript(&self, id: &str) -> PathBuf {
        use steamreplay_core::transcript::{self, Segment, Transcript, Word};
        use steamreplay_core::{asr, media};
        let detail = self.detail(id);
        let segment = |start: f64, text: &str, (a, b): (&str, &str)| Segment {
            start_s: start,
            end_s: start + 4.0,
            text: text.to_owned(),
            words: vec![Word::new(start, start + 2.0, a), Word::new(start + 2.0, start + 4.0, b)],
            ..Default::default()
        };
        let t = Transcript {
            model: asr::model_id(),
            duration_s: media::duration_s(&detail),
            speech_s: 16.0,
            segments: vec![
                segment(0.0, "first", ("fi", "rst")),
                segment(10.0, "second", ("sec", "ond")),
                segment(20.0, "third", ("thi", "rd")),
                segment(30.0, "fourth", ("fou", "rth")),
            ],
        };
        let (spoken, others) = Listen::for_speech(&detail).split_first().unwrap();
        for &silent in others {
            self.place_words_of(id, silent, &[]);
        }
        let path = transcript::cache_file(&self.env.cache_root, &detail, *spoken);
        transcript::save(&path, &t).unwrap();
        path
    }

    /// Writes a transcript cache for recording `id` through core's save function with these words
    /// (start time, text; each 0.5 s long), all in one segment as given.
    pub fn place_words(&self, id: &str, words: &[(f64, &str)]) {
        self.place_words_of(id, Listen::Mix, words);
    }

    /// Like [`Self::place_words`], for the transcript of one of the recording's sounds.
    pub fn place_words_of(&self, id: &str, listen: Listen, words: &[(f64, &str)]) {
        use steamreplay_core::transcript::{self, Segment, Transcript, Word};
        use steamreplay_core::{asr, media};
        let detail = self.detail(id);
        let words: Vec<Word> = words.iter().map(|&(start, text)| Word::new(start, start + 0.5, text)).collect();
        let segments = match (words.first(), words.last()) {
            (Some(first), Some(last)) => vec![Segment {
                start_s: first.start_s,
                end_s: last.end_s,
                text: words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "),
                words: words.clone(),
                ..Default::default()
            }],
            _ => Vec::new(),
        };
        let t = Transcript { model: asr::model_id(), duration_s: media::duration_s(&detail), speech_s: 0.0, segments };
        transcript::save(&transcript::cache_file(&self.env.cache_root, &detail, listen), &t).unwrap();
    }
}

/// Whether core's lookup finds the Parakeet and VAD files without a caller folder, as the CLI does
/// (e.g. after `pnpm fetch-asr-model` in the source tree). Tests can't make them unfindable then.
pub fn asr_models_findable() -> bool {
    use steamreplay_core::asr;
    asr::find_asr_dir(None).is_ok() && asr::find_vad_model(None).is_ok()
}

/// Asserts that a call without a usable transcript cache went on to transcribe: without the ASR
/// files it fails as `model`; with them it fails on the fake (non-audio) chunks as `ffmpeg`.
pub fn assert_transcription_attempted(e: &Value) {
    let want = if asr_models_findable() { "ffmpeg" } else { "model" };
    assert_eq!(e["kind"], want, "{e}");
}

/// The real recording of the opt-in tests, `STEAMREPLAY_SESSION_DIR=<…/gamerecordings/video/bg_…>`.
/// `None` (with a note) when it is not set or the ASR files are missing.
pub fn real_recording() -> Option<PathBuf> {
    let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
        eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
        return None;
    };
    if !asr_models_findable() {
        eprintln!("ASR models missing (run `pnpm fetch-asr-model`), skipping");
        return None;
    }
    Some(PathBuf::from(dir))
}

impl TestEnv {
    /// A new env whose recordings folder override is `root` (a `gamerecordings` folder).
    pub fn with_recordings_root(root: &Path) -> Self {
        let t = Self::new();
        t.set_setting("recordingsRootOverride", Value::String(root.to_string_lossy().into_owned()));
        t
    }
}

impl TestEnv {
    /// The id `recordings` gives the bg folder `dir`.
    pub fn id_of(&self, dir: &Path) -> String {
        let suffix = format!("/bg/{}", dir.file_name().unwrap().to_string_lossy());
        let all = self.run(&["recordings"]).ok();
        let found = all.as_array().unwrap().iter().filter_map(|r| r["id"].as_str()).find(|id| id.ends_with(&suffix));
        found.unwrap_or_else(|| panic!("no recording {suffix}: {all}")).to_owned()
    }
}

fn fixture(name: &str) -> String {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/tests/fixtures");
    fs::read_to_string(dir.join(name)).unwrap()
}

/// Writes a manifest of a recording that was finished an hour ago: one just written means that it is
/// still being written.
fn write_manifest(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    let manifest = fs::File::options().write(true).open(path).unwrap();
    manifest.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
}

fn touch_chunks(dir: &Path, numbers: impl IntoIterator<Item = u32>) {
    fs::create_dir_all(dir).unwrap();
    for n in numbers {
        fs::write(dir.join(format!("chunk-stream0-{n:05}.m4s")), b"v").unwrap();
        fs::write(dir.join(format!("chunk-stream1-{n:05}.m4s")), b"a").unwrap();
    }
}

/// The recording scanner's fake tree (see `scans_tree` in core): two background recordings
/// with timelines, a pruned one, a just-created empty one and a Steam clip.
/// No Steam roots exist, so game names come out as "App <id>" except where noted.
pub fn build_recordings_tree(root: &Path) {
    let bg = root.join("video/bg_1445790_20261015_210120");
    touch_chunks(&bg, 1..=1240);
    write_manifest(&bg.join("session.mpd"), &fixture("session_1445790.mpd"));
    let pruned = root.join("video/bg_1623730_20261010_164846");
    touch_chunks(&pruned, 3418..=3420);
    write_manifest(&pruned.join("session.mpd"), &fixture("session_1623730_pruned.mpd"));
    fs::create_dir_all(root.join("video/bg_1623730_20261016_100000")).unwrap();
    fs::create_dir_all(root.join("video/not_a_session")).unwrap();
    fs::create_dir_all(root.join("timelines")).unwrap();
    fs::write(
        root.join("timelines/timeline_144579020261015_210113.json"),
        fixture("timeline_144579020261015_210113.json"),
    )
    .unwrap();
    let clip = root.join("clips/clip_1478500_20260913_011121");
    touch_chunks(&clip.join("video/bg_1478500_20260912_225341"), 1..=2);
    fs::write(clip.join("video/bg_1478500_20260912_225341/session.mpd"), fixture("session_clip_1478500.mpd")).unwrap();
    fs::create_dir_all(clip.join("timelines")).unwrap();
    fs::write(
        clip.join("timelines/timeline_147850020260912_225333.json"),
        fixture("timeline_147850020260912_225333.json"),
    )
    .unwrap();
}

/// Length of [`speech_recording`].
pub const SPEECH_RECORDING_S: f64 = 420.0;

/// A `gamerecordings` folder with one background recording that has an audio track: 7 minutes of
/// a sine tone over black video in Steam's chunk layout, made with ffmpeg once and kept in
/// Cargo's test temp folder. `None` (with a note) without ffmpeg. Read-only for tests.
pub fn speech_recording() -> Option<&'static Path> {
    use std::sync::OnceLock;
    use steamreplay_core::media::ffmpeg;
    static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
    ROOT.get_or_init(|| {
        let paths = match ffmpeg::locate(None) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("ffmpeg not found, skipping ({e})");
                return None;
            }
        };
        let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join("speech-recording-v1");
        if root.join("done").is_file() {
            return Some(root);
        }
        let _ = fs::remove_dir_all(&root);
        let dir = root.join("video/bg_1445790_20261015_210120");
        fs::create_dir_all(&dir).unwrap();
        let status = std::process::Command::new(&paths.ffmpeg)
            .args(["-hide_banner", "-nostdin", "-v", "error"])
            .args(["-f", "lavfi", "-i", &format!("color=c=black:size=64x64:rate=1:duration={SPEECH_RECORDING_S}")])
            .args(["-f", "lavfi", "-i", &format!("sine=frequency=440:sample_rate=48000:duration={SPEECH_RECORDING_S}")])
            .args([
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-c:v",
                "libx264",
                "-g",
                "3",
                "-keyint_min",
                "3",
                "-sc_threshold",
                "0",
            ])
            .args(["-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2"])
            .args(["-f", "dash", "-seg_duration", "3", "-use_template", "1", "-use_timeline", "0"])
            .args(["-init_seg_name", "init-stream$RepresentationID$.m4s"])
            .args(["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s"])
            // `/` only: with `\` ffmpeg's dash muxer does not find the folder and writes the chunks to the current one.
            .arg(dir.join("out.mpd").to_str().unwrap().replace('\\', "/"))
            .status()
            .unwrap();
        assert!(status.success(), "ffmpeg could not make the test recording");
        fs::remove_file(dir.join("out.mpd")).unwrap();
        assert!(dir.join("chunk-stream1-00001.m4s").is_file(), "an audio stream");
        fs::write(root.join("done"), b"").unwrap();
        Some(root)
    })
    .as_deref()
}
