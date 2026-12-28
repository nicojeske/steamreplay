//! Exporting a Clip from a Recording: the one place that snaps the range, names the file, picks the
//! encoder (with its software fallback), runs the export in a job folder, forwards progress and logs
//! the result. The export panel (with a preset) and a Highlight's clip on approve
//! (exact range, Original preset, ADR 0002) both go through [`export`]. Everything it needs comes in as
//! arguments ([`Deps`], [`Job`]); it never reads the Tauri app handle or managed state, so tests call
//! it with a stand-in ffmpeg.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::encoders::{self, Capabilities};
use super::export::{self, ClipSound, EncodeOpts, Encoding, ExportResult, Exported, JoinInput, PreciseRange, Snap};
use super::preview::Backend;
use steamreplay_core::error::{AppError, AppResult, Message};
use steamreplay_core::highlights::{ClipRequest, Segment};
use steamreplay_core::ledger::LoggedSound;
use steamreplay_core::media::ffmpeg::{FfmpegPaths, ProgressFn};
use steamreplay_core::steam::nightcap::TracksNote;
use steamreplay_core::steam::recordings::SessionDetail;
use steamreplay_core::tracks::has_tracks;

/// What this machine offers: the ffmpeg to run, and how an encode picks its encoder (what the
/// ffmpeg can encode, and the GPU family of the preview backend).
#[derive(Clone)]
pub struct Deps {
    pub paths: FfmpegPaths,
    pub caps: Arc<Capabilities>,
    pub backend: Backend,
}

/// One run: its job folder (removed when the export ends, however it ends), where progress goes
/// (fractions from 0 to 1) and how to cancel it.
#[derive(Clone)]
pub struct Job {
    pub dir: PathBuf,
    pub progress: ProgressFn,
    pub cancel: CancellationToken,
}

/// Where the clip goes.
#[derive(Clone, Copy)]
pub enum Target<'a> {
    /// `<dir>/<name>.mp4`, or the default file name without a `name` (blank counts as none); made
    /// unique. The mp4 title is the name, else the recording's game and start time.
    Folder { dir: &'a Path, name: Option<&'a str> },
    /// Exactly this file, replacing what is there. Its folder exists.
    File { path: &'a Path, title: &'a str },
}

/// Whether an export can go into a folder the user typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportFolder {
    Ready,
    /// Nothing is there yet.
    Missing,
    /// A file is in its place, or in the place of a folder on the way to it.
    NotAFolder,
    /// Not a full path, so it would land wherever the app happens to run.
    Relative,
}

pub fn check_folder(dir: &Path) -> ExportFolder {
    if !dir.is_absolute() {
        return ExportFolder::Relative;
    }
    match std::fs::metadata(dir) {
        Ok(m) if m.is_dir() => ExportFolder::Ready,
        Ok(_) => ExportFolder::NotAFolder,
        // A file on the way to it.
        Err(e) if e.kind() == std::io::ErrorKind::NotADirectory => ExportFolder::NotAFolder,
        Err(_) if dir.ancestors().skip(1).any(Path::is_file) => ExportFolder::NotAFolder,
        Err(_) => ExportFolder::Missing,
    }
}

/// What the user is told about a folder no export can go into; `None` when it is ready.
pub fn folder_message(dir: &Path, state: ExportFolder) -> Option<String> {
    let at = dir.display();
    match state {
        ExportFolder::Ready => None,
        ExportFolder::Missing => Some(format!("The export folder {at} is not there.")),
        ExportFolder::NotAFolder => Some(format!("{at} is a file, not a folder.")),
        ExportFolder::Relative => Some(format!("The export folder {at} is not a full path.")),
    }
}

/// What a failed export into `dir` tells the user, in place of the system's and ffmpeg's text,
/// which becomes the details. Messages that are already plain ([`AppError::Refused`] among them) stay.
pub fn plain_error(e: AppError, dir: &Path) -> AppError {
    let io = match &e {
        AppError::Io(_) => true,
        AppError::Ffmpeg(_) => false,
        _ => return e,
    };
    let at = dir.display();
    let message = folder_message(dir, check_folder(dir)).unwrap_or_else(|| {
        if io {
            format!("The export couldn't read or write a file. Check that {at} can be written to and the drive has free space.")
        } else {
            format!("ffmpeg couldn't write the clip. Check that {at} can be written to and the drive has free space.")
        }
    });
    let message = Message::new(message, e.full());
    if io { AppError::Io(message) } else { AppError::Ffmpeg(message) }
}

pub struct Request<'a> {
    /// What the clip is, in seconds of the recording: at least one segment, in time order, each cut
    /// exactly and joined to the next with a crossfade ([`export::join`]).
    pub segments: &'a [Segment],
    pub opts: EncodeOpts,
    pub target: Target<'a>,
}

/// A written Clip.
#[derive(Debug, Clone)]
pub struct Clip {
    pub result: ExportResult,
    /// The name the user gave it (trimmed), if any.
    pub name: Option<String>,
    /// What it got for its sound.
    pub sound: LoggedSound,
}

fn segment_s(detail: &SessionDetail) -> f64 {
    detail.mpd.as_ref().map_or(3.0, |m| m.segment_duration_s)
}

/// The chunks that cover the selection.
pub fn snap(detail: &SessionDetail, in_s: f64, out_s: f64) -> AppResult<Snap> {
    export::chunk_range(&detail.chunks, segment_s(detail), in_s, out_s)
}

/// Where the file name's time comes from: `in_s`, within the chunks on disk.
fn name_time(detail: &SessionDetail, in_s: f64) -> AppResult<f64> {
    let s = snap(detail, in_s, in_s)?;
    Ok(in_s.clamp(s.actual_in_s, s.actual_out_s))
}

/// `<dir>/<Game>_<date>.mp4` for the in point, made unique.
pub fn default_path(detail: &SessionDetail, dir: &Path, in_s: f64) -> AppResult<PathBuf> {
    let t = name_time(detail, in_s)?;
    let name = export::default_file_name(&detail.summary.game_name, detail.summary.local_time(t));
    Ok(export::dedupe(&dir.join(name)))
}

/// The source size of `detail`'s recording, when its manifest says.
fn source_size(detail: &SessionDetail) -> Option<(u32, u32)> {
    detail.mpd.as_ref().and_then(|m| m.video.width.zip(m.video.height))
}

/// The sound of a clip of `detail`'s recording: its Tracks too, always, when they are separate.
fn clip_sound(detail: &SessionDetail) -> ClipSound {
    if detail.separate_tracks { ClipSound::Tracks } else { ClipSound::Mix }
}

/// What the ledger is to say of a clip of `detail`'s recording that got `sound`. It had to do without Tracks
/// because one can't be read where the recording has them, or lost them all with a missing init file.
fn logged_sound(detail: &SessionDetail, sound: ClipSound) -> LoggedSound {
    match sound {
        ClipSound::Tracks => LoggedSound::Tracks,
        ClipSound::Mix if detail.separate_tracks || detail.tracks_note == Some(TracksNote::Incomplete) => {
            LoggedSound::TracksUnreadable
        }
        ClipSound::Mix => LoggedSound::Mix,
    }
}

/// The encoder of an encode with `opts` and `sound` from a source of size `src`, and its software fallback.
fn encoding(deps: &Deps, opts: EncodeOpts, src: Option<(u32, u32)>, sound: ClipSound) -> AppResult<Encoding> {
    let choice = encoders::choose(deps.backend, opts.codec, &deps.caps)
        .ok_or_else(|| AppError::Refused(format!("this ffmpeg has no {:?} encoder", opts.codec)))?;
    let fallback = encoders::software(opts.codec, &deps.caps);
    Ok(Encoding { choice, fallback, opts, src, sound })
}

/// The exact cut of `in_s..out_s` inside `snap`, at least one frame of the output long.
fn cut(snap: &Snap, in_s: f64, out_s: f64, opts: &EncodeOpts) -> PreciseRange {
    export::precise_range(snap, in_s, out_s, 1.0 / f64::from(opts.fps.unwrap_or(60).max(1)))
}

/// The output file, its mp4 title and the clean name the user gave.
fn output(detail: &SessionDetail, req: &Request) -> AppResult<(PathBuf, String, Option<String>)> {
    match req.target {
        Target::File { path, title } => Ok((path.to_owned(), title.to_owned(), None)),
        Target::Folder { dir, name } => {
            let name = name.map(str::trim).filter(|n| !n.is_empty()).map(str::to_owned);
            std::fs::create_dir_all(dir).map_err(|e| AppError::Io(format!("{}: {e}", dir.display()).into()))?;
            let file = match &name {
                Some(n) => export::clip_file_name(n),
                None => {
                    let t = name_time(detail, req.segments.first().map_or(0.0, |s| s.start_s))?;
                    export::default_file_name(&detail.summary.game_name, detail.summary.local_time(t))
                }
            };
            let title =
                name.clone().unwrap_or_else(|| format!("{} {}", detail.summary.game_name, detail.summary.started_at));
            Ok((export::dedupe(&dir.join(file)), title, name))
        }
    }
}

/// Exports the selection of `detail`'s recording as `req` says. A failed or cancelled export leaves
/// no output file and no job folder.
pub async fn export(deps: &Deps, detail: &SessionDetail, req: &Request<'_>, job: &Job) -> AppResult<Clip> {
    let [segment] = req.segments else {
        return export_segments(deps, detail, req, job).await;
    };
    let snap = snap(detail, segment.start_s, segment.end_s)?;
    let (out, title, name) = output(detail, req)?;
    let enc = encoding(deps, req.opts, source_size(detail), clip_sound(detail))?;
    let range = cut(&snap, segment.start_s, segment.end_s, &req.opts);
    let (actual_in_s, actual_out_s) = (range.actual_in_s, range.actual_out_s);
    let started = std::time::Instant::now();
    let done = export::export(
        &deps.paths,
        &detail.summary.dir,
        &snap,
        &range,
        &enc,
        &title,
        &out,
        &job.dir,
        job.progress.clone(),
        &job.cancel,
    )
    .await?;
    log::info!(
        "exported {actual_in_s:.2}–{actual_out_s:.2} s ({} chunks) to {} with {}{} in {:?}",
        snap.chunks(),
        out.display(),
        done.encoder,
        if done.fell_back { " (software fallback)" } else { "" },
        started.elapsed()
    );
    let result = ExportResult {
        path: out,
        actual_in_s,
        actual_out_s,
        segments: vec![Segment { start_s: actual_in_s, end_s: actual_out_s }],
        size_bytes: done.size_bytes,
        encoder: done.encoder,
        fell_back: done.fell_back,
    };
    Ok(Clip { result, name, sound: logged_sound(detail, done.sound) })
}

/// The segments of `req`, each cut exactly with its options and joined with a crossfade.
async fn export_segments(deps: &Deps, detail: &SessionDetail, req: &Request<'_>, job: &Job) -> AppResult<Clip> {
    if req.segments.is_empty() {
        return Err(AppError::NotFound("nothing to export".into()));
    }
    let cuts = req
        .segments
        .iter()
        .map(|s| Ok((snap(detail, s.start_s, s.end_s)?, s)))
        .map(|r: AppResult<_>| r.map(|(snap, s)| (snap, cut(&snap, s.start_s, s.end_s, &req.opts))))
        .collect::<AppResult<Vec<_>>>()?;
    let (out, title, name) = output(detail, req)?;
    let enc = encoding(deps, req.opts, source_size(detail), clip_sound(detail))?;
    let started = std::time::Instant::now();
    let done = export::export_joined(
        &deps.paths,
        &detail.summary.dir,
        &cuts,
        &enc,
        &title,
        &out,
        &job.dir,
        job.progress.clone(),
        &job.cancel,
    )
    .await?;
    let ranges: Vec<String> =
        cuts.iter().map(|(_, r)| format!("{:.2}–{:.2} s", r.actual_in_s, r.actual_out_s)).collect();
    log::info!(
        "exported {} joined to {} with {}{} in {:?}",
        ranges.join(", "),
        out.display(),
        done.encoder,
        if done.fell_back { " (software fallback)" } else { "" },
        started.elapsed()
    );
    let (first, last) = (&cuts[0].1, &cuts[cuts.len() - 1].1);
    let result = ExportResult {
        path: out,
        actual_in_s: first.actual_in_s,
        actual_out_s: last.actual_out_s,
        segments: cuts.iter().map(|(_, r)| Segment { start_s: r.actual_in_s, end_s: r.actual_out_s }).collect(),
        size_bytes: done.size_bytes,
        encoder: done.encoder,
        fell_back: done.fell_back,
    };
    Ok(Clip { result, name, sound: logged_sound(detail, done.sound) })
}

/// Writes `inputs` (each a range of a file, with the streams of `sound`) into `out` as one clip: each input cut exactly, joined
/// to the next in order with a crossfade of [`export::CROSSFADE_S`] in picture and sound (a cut
/// where an input is shorter than that), re-encoded with the Original preset, the hardware encoder
/// falling back to software. Progress through `job` covers the joined length; a failed or
/// cancelled join leaves no output file.
async fn join(
    deps: &Deps,
    inputs: &[JoinInput],
    sound: ClipSound,
    title: &str,
    out: &Path,
    job: &Job,
) -> AppResult<Exported> {
    let enc = encoding(deps, export::ORIGINAL_OPTS, None, sound)?;
    export::join(&deps.paths, inputs, &enc, title, out, &job.dir, job.progress.clone(), &job.cancel).await
}

/// The sound of a gag video of `clips`: Tracks only if the file of every one has them, so that none is missing
/// in the middle.
async fn joined_sound(deps: &Deps, clips: &[PathBuf], job: &Job) -> AppResult<ClipSound> {
    for clip in clips {
        if !has_tracks(&deps.paths, clip, &job.cancel).await? {
            return Ok(ClipSound::Mix);
        }
    }
    Ok(ClipSound::Tracks)
}

/// The gag video (ADR 0005): the whole of each of `clips`, in the order given, joined as [`join`] says, at the first
/// clip's frame rate. It has Tracks if all of them do, else the Mix alone.
pub async fn join_clips(deps: &Deps, clips: &[PathBuf], title: &str, out: &Path, job: &Job) -> AppResult<Exported> {
    let sound = joined_sound(deps, clips, job).await?;
    let mut inputs = Vec::with_capacity(clips.len());
    for clip in clips {
        let duration_s = export::file_duration(&deps.paths, clip, &job.cancel).await?;
        inputs.push(JoinInput::of_file(clip, sound, 0.0, duration_s));
    }
    join(deps, &inputs, sound, title, out, job).await
}

/// The export of a Highlight's clip (ADR 0002): the segments [`steamreplay_core::highlights::approve`]
/// asks for, each re-encoded exactly with the Original preset and joined with a crossfade, into
/// `clip.out`.
pub fn highlight_request<'a>(clip: &ClipRequest<'a>) -> Request<'a> {
    Request {
        segments: clip.segments,
        opts: export::ORIGINAL_OPTS,
        target: Target::File { path: clip.out, title: clip.title },
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::media::encoders::{Quality, VideoCodec};
    use steamreplay_core::highlights::{self, Kind, Segment, Status, Suggestion, TitledSegments};
    use steamreplay_core::media::ffmpeg::FfmpegSource;
    use steamreplay_core::steam::recordings::{self, ChunkInventory, SessionKind, SessionSummary};

    const RECORDING: &str = "1/bg/bg_1_20261015_210120";

    /// A recording of three 3 s chunks (1 to 3) of a game called "Foo: Bar" that started at
    /// 2026-10-15 21:01:20, in a folder of `root`.
    fn recording(root: &Path) -> SessionDetail {
        let dir = root.join("bg_1_20261015_210120");
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["init-stream0.m4s", "init-stream1.m4s"] {
            std::fs::write(dir.join(name), b"init").unwrap();
        }
        for n in 1..=3 {
            std::fs::write(dir.join(format!("chunk-stream0-{n:05}.m4s")), b"video").unwrap();
            std::fs::write(dir.join(format!("chunk-stream1-{n:05}.m4s")), b"audio").unwrap();
        }
        let started_at = "2026-10-15T21:01:20".to_owned();
        SessionDetail {
            summary: SessionSummary {
                id: RECORDING.into(),
                kind: SessionKind::Background,
                account_id: "1".into(),
                app_id: "1".into(),
                game_name: "Foo: Bar".into(),
                started: chrono::NaiveDateTime::parse_from_str(&started_at, "%Y-%m-%dT%H:%M:%S").unwrap(),
                started_at,
                started_utc: chrono::NaiveDateTime::parse_from_str("2026-10-15T21:01:20", "%Y-%m-%dT%H:%M:%S").unwrap(),
                zone: |utc| utc,
                duration_s: 9.0,
                offset_s: 0.0,
                offset_known: true,
                marker_count: 0,
                size_bytes: 3000,
                dir,
            },
            read_at: recordings::ReadAt::now(),
            mpd: None,
            mpd_error: None,
            chunks: ChunkInventory { first: 1, last: 3, count: 3, missing: vec![] },
            offset_s: 0.0,
            markers: vec![],
            markers_outside: 0,
            timeline_file: None,
            timeline_lead_s: None,
            timeline_end_s: None,
            separate_tracks: false,
            tracks_note: None,
        }
    }

    fn opts(codec: VideoCodec) -> EncodeOpts {
        EncodeOpts { codec, ..export::ORIGINAL_OPTS }
    }

    fn job(root: &Path) -> Job {
        Job { dir: root.join("job"), progress: Arc::new(|_| {}), cancel: CancellationToken::new() }
    }

    /// 1 to 8 s of the recording with the Original preset.
    fn request(target: Target<'_>) -> Request<'_> {
        Request { segments: &[Segment { start_s: 1.0, end_s: 8.0 }], opts: export::ORIGINAL_OPTS, target }
    }

    /// Deps for an ffmpeg that has `encoders` and, for a hardware encoder, the CUDA backend.
    fn deps(ffmpeg: PathBuf, encoders: &str) -> Deps {
        let list: String = encoders.split_whitespace().map(|e| format!(" V....D {e}    {e}\n")).collect();
        Deps {
            paths: FfmpegPaths { ffprobe: ffmpeg.clone(), ffmpeg, version: "stub".into(), source: FfmpegSource::Path },
            caps: Arc::new(Capabilities::parse(&list, "Hardware acceleration methods:\ncuda\n")),
            backend: Backend::Cuda,
        }
    }

    #[test]
    fn the_default_name_comes_from_the_game_and_the_time_of_the_in_point() {
        let root = tempfile::tempdir().unwrap();
        let detail = recording(root.path());
        let out = root.path().join("out");
        // The exact in point, 1.5 s in, not the start of its chunk.
        assert_eq!(default_path(&detail, &out, 1.5).unwrap(), out.join("Foo_Bar_2026-10-15_21-01-21.mp4"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("Foo_Bar_2026-10-15_21-01-21.mp4"), b"").unwrap();
        assert_eq!(default_path(&detail, &out, 1.5).unwrap(), out.join("Foo_Bar_2026-10-15_21-01-21_2.mp4"));
    }

    // The stand-in ffmpeg is a shell script, so these tests run where there is a `sh`; elsewhere
    // (Windows) they compile and are ignored with that reason.
    mod with_stub_ffmpeg {
        use super::*;

        /// An `ffmpeg` that logs its arguments to `<script>.log`, then runs `body` (shell). The output
        /// file of an export is its last argument, in `$last`.
        pub(super) fn stub(root: &Path, body: &str) -> PathBuf {
            let path = root.join("ffmpeg");
            let script =
                format!("#!/bin/sh\nfor a in \"$@\"; do last=\"$a\"; done\necho \"$@\" >> \"$0.log\"\n{body}\n");
            std::fs::write(&path, script).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            path
        }

        /// An ffmpeg that writes its output file; one that is told to use `broken` fails.
        fn working(root: &Path, broken: &str) -> PathBuf {
            stub(
                root,
                &format!(
                    "case \" $* \" in *\" {broken} \"*) echo 'no device' >&2; exit 1;; esac\necho clip > \"$last\""
                ),
            )
        }

        fn calls(ffmpeg: &Path) -> Vec<String> {
            let log = std::fs::read_to_string(format!("{}.log", ffmpeg.display())).unwrap_or_default();
            log.lines().map(str::to_owned).collect()
        }

        fn files(dir: &Path) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(dir)
                .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
                .unwrap_or_default();
            names.sort();
            names
        }

        #[test]
        fn the_default_file_name_is_the_clock_time_also_across_a_clock_change() {
            use chrono::TimeZone as _;
            let root = tempfile::tempdir().unwrap();
            let mut detail = recording(root.path());
            // A second before 03:00 CEST becomes 02:00 CET.
            detail.summary.started_utc = "2026-10-25T00:59:59".parse().unwrap();
            detail.summary.zone = |utc| chrono_tz::Europe::Berlin.from_utc_datetime(&utc).naive_local();
            let path = default_path(&detail, root.path(), 3.0).unwrap();
            assert_eq!(path.file_name().unwrap(), "Foo_Bar_2026-10-25_02-00-02.mp4");
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn an_export_without_a_name_gets_the_default_file_name_and_is_made_unique() {
            let root = tempfile::tempdir().unwrap();
            let detail = recording(root.path());
            let deps = deps(working(root.path(), "unused"), "libx265");
            let out = root.path().join("out");
            let run = || async {
                let target = Target::Folder { dir: &out, name: Some("  ") };
                export(&deps, &detail, &request(target), &job(root.path())).await.unwrap()
            };
            let first = run().await;
            let second = run().await;
            assert_eq!(first.result.path, out.join("Foo_Bar_2026-10-15_21-01-21.mp4"));
            assert_eq!(second.result.path, out.join("Foo_Bar_2026-10-15_21-01-21_2.mp4"));
            assert_eq!(first.name, None);
            // The selection itself, not the whole chunks around it.
            assert_eq!((first.result.actual_in_s, first.result.actual_out_s), (1.0, 8.0));
            assert_eq!(first.result.encoder, "libx265");
            assert!(first.result.size_bytes > 0);
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn an_export_with_a_name_uses_it_for_the_file_and_the_title_and_is_made_unique() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = working(root.path(), "unused");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "libx265");
            let out = root.path().join("out");
            let run = || async {
                let target = Target::Folder { dir: &out, name: Some(" Ace: on Inferno ") };
                export(&deps, &detail, &request(target), &job(root.path())).await.unwrap()
            };
            let (first, second) = (run().await, run().await);
            assert_eq!(first.result.path, out.join("Ace on Inferno.mp4"));
            assert_eq!(second.result.path, out.join("Ace on Inferno_2.mp4"));
            assert_eq!(first.name.as_deref(), Some("Ace: on Inferno"));
            assert!(calls(&ffmpeg)[0].contains("title=Ace: on Inferno"), "{:?}", calls(&ffmpeg));
            // Only the clips are left: no job folder, no partial file.
            assert_eq!(files(&out), ["Ace on Inferno.mp4", "Ace on Inferno_2.mp4"]);
            assert!(!root.path().join("job").exists());
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn progress_runs_to_one() {
            let root = tempfile::tempdir().unwrap();
            let detail = recording(root.path());
            let deps = deps(working(root.path(), "unused"), "libx265");
            let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
            let job = Job {
                progress: {
                    let seen = seen.clone();
                    Arc::new(move |f| seen.lock().unwrap().push(f))
                },
                ..job(root.path())
            };
            let out = root.path().join("out");
            export(&deps, &detail, &request(Target::Folder { dir: &out, name: None }), &job).await.unwrap();
            let seen = seen.lock().unwrap();
            assert_eq!(seen.last(), Some(&1.0));
            assert!(seen.windows(2).all(|w| w[0] <= w[1]), "{seen:?}");
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_precise_export_falls_back_to_the_software_encoder_when_the_hardware_one_fails() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = working(root.path(), "hevc_nvenc");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "hevc_nvenc libx265");
            let out = root.path().join("out");
            let req = Request {
                segments: &[Segment { start_s: 1.0, end_s: 8.0 }],
                opts: opts(VideoCodec::Hevc),
                target: Target::Folder { dir: &out, name: Some("clip") },
            };
            let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            assert_eq!((clip.result.encoder.as_str(), clip.result.fell_back), ("libx265", true));
            assert_eq!((clip.result.actual_in_s, clip.result.actual_out_s), (1.0, 8.0));
            assert!(clip.result.path.is_file());
            let calls = calls(&ffmpeg);
            assert_eq!(calls.len(), 2, "{calls:?}");
            assert!(calls[0].contains("-c:v hevc_nvenc") && calls[1].contains("-c:v libx265"), "{calls:?}");
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_precise_export_uses_the_hardware_encoder_when_it_works() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = working(root.path(), "unused");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "hevc_nvenc libx265");
            let out = root.path().join("out");
            let req = Request {
                segments: &[Segment { start_s: 1.0, end_s: 8.0 }],
                opts: opts(VideoCodec::Hevc),
                target: Target::Folder { dir: &out, name: None },
            };
            let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            assert_eq!((clip.result.encoder.as_str(), clip.result.fell_back), ("hevc_nvenc", false));
            assert_eq!(calls(&ffmpeg).len(), 1);
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_failing_software_encoder_fails_the_export_and_leaves_nothing() {
            let root = tempfile::tempdir().unwrap();
            let detail = recording(root.path());
            let deps = deps(working(root.path(), "libx265"), "libx265");
            let out = root.path().join("out");
            let req = Request {
                segments: &[Segment { start_s: 1.0, end_s: 8.0 }],
                opts: opts(VideoCodec::Hevc),
                target: Target::Folder { dir: &out, name: Some("clip") },
            };
            let err = export(&deps, &detail, &req, &job(root.path())).await.unwrap_err();
            assert!(matches!(err, AppError::Ffmpeg(_)), "{err:?}");
            assert!(files(&out).is_empty(), "{:?}", files(&out));
            assert!(!root.path().join("job").exists());
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_cancelled_export_leaves_no_output_file() {
            let root = tempfile::tempdir().unwrap();
            let detail = recording(root.path());
            let deps = deps(stub(root.path(), "echo partial > \"$last\"\nexec sleep 30"), "libx265");
            let job = job(root.path());
            let cancel = job.cancel.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                cancel.cancel();
            });
            let out = root.path().join("out");
            let err = export(&deps, &detail, &request(Target::Folder { dir: &out, name: Some("clip") }), &job)
                .await
                .unwrap_err();
            assert!(matches!(err, AppError::Cancelled), "{err:?}");
            assert!(files(&out).is_empty(), "{:?}", files(&out));
            assert!(!root.path().join("job").exists());
        }

        /// The data folder with one suggestion, `h1`, covering 1 to 8 s of the recording.
        fn with_suggestion(root: &Path) -> PathBuf {
            let data = root.join("data");
            let batch = [Suggestion {
                segments: vec![Segment { start_s: 1.0, end_s: 8.0 }],
                kind: Kind::Funny,
                title: "Ace".into(),
                reason: "laughter".into(),
                quote: None,
                rank: 3,
            }];
            highlights::add_suggestions(&data, RECORDING, 0.0, "test", "2026-10-15T22:00:00+00:00", &batch, true)
                .unwrap();
            data
        }

        fn approve(
            data: &Path,
            deps: &Deps,
            detail: &SessionDetail,
            job: &Job,
        ) -> AppResult<highlights::HighlightRecord> {
            let saved = TitledSegments { segments: vec![Segment { start_s: 2.0, end_s: 7.0 }], title: "Ace!".into() };
            highlights::approve(data, RECORDING, 0.0, "h1", Status::Suggested, &saved, &[], |clip| {
                tauri::async_runtime::block_on(export(deps, detail, &highlight_request(clip), job)).map(|_| ())
            })
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn approving_writes_the_clip_of_the_saved_range_and_keeps_the_record() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = working(root.path(), "unused");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "libx265");
            let data = with_suggestion(root.path());
            let job = job(root.path());
            let record = tokio::task::spawn_blocking({
                let (data, deps, detail, job) = (data.clone(), deps.clone(), detail.clone(), job.clone());
                move || approve(&data, &deps, &detail, &job)
            })
            .await
            .unwrap()
            .unwrap();
            assert_eq!(record.status, Status::Kept);
            let clip = PathBuf::from(record.clip.expect("a kept highlight has a clip"));
            assert_eq!(clip, highlights::clip_path(&data, RECORDING, "h1"));
            assert!(clip.is_file());
            // Original preset: HEVC at CRF 22, the exact range, the highlight's title.
            let call = &calls(&ffmpeg)[0];
            assert!(call.contains("-c:v libx265") && call.contains("-crf 22"), "{call}");
            assert!(call.contains("-ss 2.000000") && call.contains("-t 5.000000"), "{call}");
            assert!(call.contains("title=Ace!"), "{call}");
        }

        /// An ffmpeg (and ffprobe) for joined exports: it answers a start time of 0 and 60 frames per
        /// second, then runs `body`.
        fn joining(root: &Path, body: &str) -> PathBuf {
            let probes = "*format=start_time*) echo 0.000000; exit 0;; *stream=avg_frame_rate*) echo 60/1; exit 0;;";
            stub(root, &format!("case \" $* \" in {probes} esac\n{body}"))
        }

        /// The encodes `ffmpeg` ran, without the probes.
        fn encodes(ffmpeg: &Path) -> Vec<String> {
            calls(ffmpeg).into_iter().filter(|c| c.contains("-c:v")).collect()
        }

        /// A highlight of two segments, 1–3 s and 5–8 s: 4.7 s once joined.
        const TWO: [Segment; 2] = [Segment { start_s: 1.0, end_s: 3.0 }, Segment { start_s: 5.0, end_s: 8.0 }];

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_joined_export_falls_back_to_the_software_encoder_when_the_hardware_one_fails() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = joining(
                root.path(),
                "case \" $* \" in *\" hevc_nvenc \"*) echo 'no device' >&2; exit 1;; esac\necho clip > \"$last\"",
            );
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "hevc_nvenc libx265");
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &TWO, title: "Ace" });
            let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            assert_eq!((clip.result.encoder.as_str(), clip.result.fell_back), ("libx265", true));
            assert_eq!((clip.result.actual_in_s, clip.result.actual_out_s), (1.0, 8.0));
            assert_eq!(std::fs::read_to_string(&out).unwrap(), "clip\n");
            assert!(!root.path().join("job").exists());
            let encodes = encodes(&ffmpeg);
            assert_eq!(encodes.len(), 2, "{encodes:?}");
            assert!(encodes[0].contains("-c:v hevc_nvenc") && encodes[1].contains("-c:v libx265"), "{encodes:?}");
            assert!(encodes.iter().all(|c| c.contains("xfade=") && c.contains("acrossfade=")), "{encodes:?}");
        }

        /// A hardware encoder doesn't always hold the bitrate it is given; the software one is closer to it.
        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_size_limited_clip_that_comes_out_too_big_is_made_again_in_software() {
            // Bytes written by the hardware and the software encoder, the encoder that made the clip and the
            // encodes it took, at a limit of 1 MB.
            let cases = [
                (1_100_000, 900_000, "libx265", 2),
                (1_100_000, 1_200_000, "libx265", 2),
                (1_000_000, 900_000, "hevc_nvenc", 1),
            ];
            for (hardware, software, made_by, runs) in cases {
                let root = tempfile::tempdir().unwrap();
                let body = format!(
                    "case \" $* \" in *\" hevc_nvenc \"*) head -c {hardware} /dev/zero > \"$last\";; \
                     *) head -c {software} /dev/zero > \"$last\";; esac"
                );
                let ffmpeg = joining(root.path(), &body);
                let detail = recording(root.path());
                let deps = deps(ffmpeg.clone(), "hevc_nvenc libx265");
                let out = root.path().join("clip.mp4");
                let limited = EncodeOpts { target: Quality::MaxSizeMb { mb: 1 }, ..opts(VideoCodec::Hevc) };
                for segments in [&[Segment { start_s: 1.0, end_s: 8.0 }][..], &TWO] {
                    let target = Target::File { path: &out, title: "Ace" };
                    let req = Request { segments, opts: limited, target };
                    let before = encodes(&ffmpeg).len();
                    let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                    assert_eq!(clip.result.encoder, made_by, "{hardware}");
                    assert_eq!(clip.result.fell_back, runs == 2, "{hardware}");
                    assert_eq!(encodes(&ffmpeg).len() - before, runs, "{hardware}");
                    let kept = if runs == 2 { software } else { hardware };
                    assert_eq!(clip.result.size_bytes, kept, "{hardware}");
                }
            }
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_failing_joined_export_leaves_no_clip_and_no_job_folder() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = joining(root.path(), "echo partial > \"$last\"; echo 'broken' >&2; exit 1");
            let detail = recording(root.path());
            let deps = deps(ffmpeg, "hevc_nvenc libx265");
            let out = root.path().join("out/clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &TWO, title: "Ace" });
            let err = export(&deps, &detail, &req, &job(root.path())).await.unwrap_err();
            assert!(matches!(err, AppError::Ffmpeg(_)), "{err:?}");
            assert!(files(&root.path().join("out")).is_empty(), "{:?}", files(&root.path().join("out")));
            assert!(!root.path().join("job").exists());
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_joined_export_reports_progress_over_the_whole_joined_clip() {
            let root = tempfile::tempdir().unwrap();
            // Half of the 4.7 s joined clip written.
            let ffmpeg = joining(root.path(), "echo out_time_us=2350000 >&2\necho clip > \"$last\"");
            let detail = recording(root.path());
            let deps = deps(ffmpeg, "libx265");
            let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
            let job = Job {
                progress: {
                    let seen = seen.clone();
                    Arc::new(move |f| seen.lock().unwrap().push(f))
                },
                ..job(root.path())
            };
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &TWO, title: "Ace" });
            export(&deps, &detail, &req, &job).await.unwrap();
            let seen = seen.lock().unwrap();
            // Snapshots fill the first half, the encode the second: half the encode is 0.75.
            assert!(seen.iter().any(|f| (f - 0.75).abs() < 1e-9), "{seen:?}");
            assert_eq!(seen.last(), Some(&1.0));
            assert!(seen.windows(2).all(|w| w[0] <= w[1]), "{seen:?}");
        }

        /// The call log of `ffmpeg` with the temp folder written as `<root>`.
        fn calls_in(ffmpeg: &Path, root: &Path) -> Vec<String> {
            calls(ffmpeg).iter().map(|c| c.replace(&root.display().to_string(), "<root>")).collect()
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_one_segment_highlight_clip_runs_ffmpeg_exactly_as_before_segments() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = working(root.path(), "unused");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "hevc_nvenc libx265");
            let out = root.path().join("clip.mp4");
            let segments = [Segment { start_s: 1.5, end_s: 7.2 }];
            let req = highlight_request(&ClipRequest { out: &out, segments: &segments, title: "Ace" });
            export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            // The arguments of the release before segments (v0.7.2), recorded from it.
            assert_eq!(
                calls_in(&ffmpeg, root.path()),
                ["-hide_banner -nostdin -v error -progress pipe:2 -stats_period 0.5 -hwaccel cuda \
                     -i <root>/job/v.mp4 -i <root>/job/a.mp4 -ss 1.500000 -t 5.700000 -map 0:v:0 -map 1:a:0 \
                     -vf scale=out_range=tv,format=yuv420p -c:v hevc_nvenc -rc vbr -cq 22 -b:v 0 -preset p5 \
                     -tag:v hvc1 -color_range tv -c:a aac -b:a 160k -movflags +faststart -metadata title=Ace \
                     -f mp4 -y <root>/clip.part.mp4"]
            );
        }

        /// 720p60 cropped to 16:9 in at most 10 MB.
        const DISCORD_CROPPED: EncodeOpts = EncodeOpts {
            codec: VideoCodec::H264,
            max_height: Some(720),
            fps: Some(60),
            crop_16x9: true,
            target: Quality::MaxSizeMb { mb: 10 },
        };

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_selection_without_cuts_runs_ffmpeg_exactly_as_before_cuts() {
            {
                let root = tempfile::tempdir().unwrap();
                let ffmpeg = working(root.path(), "unused");
                let detail = recording(root.path());
                let deps = deps(ffmpeg.clone(), "h264_nvenc libx264");
                let out = root.path().join("out");
                let target = Target::Folder { dir: &out, name: Some("Ace") };
                let segments = &[Segment { start_s: 1.5, end_s: 7.2 }];
                let req = Request { segments, opts: DISCORD_CROPPED, target };
                export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                // The arguments before exports could have cuts (v0.10.3), recorded from it.
                assert_eq!(
                    calls_in(&ffmpeg, root.path()),
                    ["-hide_banner -nostdin -v error -progress pipe:2 -stats_period 0.5 -hwaccel cuda \
                         -i <root>/job/v.mp4 -i <root>/job/a.mp4 -ss 1.500000 -t 5.700000 -map 0:v:0 -map 1:a:0 \
                         -vf crop='min(iw,trunc(ih*16/9/2)*2)':ih,scale=-2:'min(ih,720)':out_range=tv,fps=60,\
                         format=yuv420p -c:v h264_nvenc -rc vbr -b:v 13173k -maxrate 13173k -bufsize 26346k \
                         -preset p5 -color_range tv -c:a aac -b:a 160k -movflags +faststart -metadata title=Ace \
                         -f mp4 -y <root>/out/Ace.part.mp4"]
                );
            }
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn every_option_applies_to_a_joined_export() {
            let root = tempfile::tempdir().unwrap();
            let ffmpeg = joining(root.path(), "echo clip > \"$last\"");
            let detail = recording(root.path());
            let deps = deps(ffmpeg.clone(), "libx264");
            let out = root.path().join("out");
            let target = Target::Folder { dir: &out, name: Some("Ace") };
            let req = Request { segments: &TWO, opts: DISCORD_CROPPED, target };
            let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            assert_eq!((clip.result.path, clip.name.as_deref()), (out.join("Ace.mp4"), Some("Ace")));
            assert_eq!(clip.result.segments, TWO);
            let call = &encodes(&ffmpeg)[0];
            let filters = "crop='min(iw,trunc(ih*16/9/2)*2)':ih,scale=-2:'min(ih,720)':out_range=tv,fps=60,format=";
            assert!(call.contains(filters), "{call}");
            // 10 MB over the joined 4.7 s, not over the 7 s from in to out.
            assert!(call.contains("-c:v libx264 -b:v 16010k -maxrate 16010k"), "{call}");
        }

        #[cfg_attr(not(unix), ignore = "the stand-in ffmpeg is a shell script")]
        #[tokio::test]
        async fn a_failed_approve_export_leaves_the_highlight_unchanged() {
            let root = tempfile::tempdir().unwrap();
            let detail = recording(root.path());
            let deps = deps(working(root.path(), "libx265"), "libx265");
            let data = with_suggestion(root.path());
            let before = std::fs::read(highlights::path(&data, RECORDING)).unwrap();
            let job = job(root.path());
            let err = tokio::task::spawn_blocking({
                let data = data.clone();
                move || approve(&data, &deps, &detail, &job)
            })
            .await
            .unwrap()
            .unwrap_err();
            assert!(matches!(err, AppError::Ffmpeg(_)), "{err:?}");
            assert_eq!(std::fs::read(highlights::path(&data, RECORDING)).unwrap(), before);
            assert!(!highlights::clip_path(&data, RECORDING, "h1").exists());
            assert_eq!(highlights::list(&data, RECORDING, 0.0).unwrap().records[0].status, Status::Suggested);
        }
    }

    // Real ffmpeg on footage it makes itself; skipped with a note where there is no ffmpeg. The tests
    // of the export queue use it too.
    pub(crate) mod with_ffmpeg {
        use super::*;
        use steamreplay_core::media::ffmpeg;
        use steamreplay_testkit::nightcap;

        /// Frames per second of [`footage`].
        const FPS: f64 = 20.0;
        const SIZE: (usize, usize) = (128, 72);

        pub(crate) fn ffmpeg_or_skip() -> Option<FfmpegPaths> {
            match ffmpeg::locate(None) {
                Ok(paths) => Some(paths),
                Err(e) => {
                    eprintln!("ffmpeg not found, skipping ({e})");
                    None
                }
            }
        }

        async fn run(paths: &FfmpegPaths, args: &[&str]) -> Vec<u8> {
            let mut cmd = ffmpeg::ffmpeg_command(paths, false);
            cmd.args(args);
            ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.unwrap()
        }

        /// The lavfi inputs of 30 s of footage whose frames say when they were filmed: the luma is
        /// `16 + 6 × whole seconds`, the blue chroma `32 + 9 × frame within the second`, all flat.
        /// The sound is a 50 ms beep at every whole second, silence between.
        fn film() -> Vec<String> {
            let (w, h) = SIZE;
            let video = format!(
                "color=c=black:s={w}x{h}:r={FPS}:d=30,format=yuv420p,\
                 geq=lum='16+6*floor(N/{FPS})':cb='32+9*mod(N,{FPS})':cr=128"
            );
            let sound = "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t\\,1)\\,0.05)':s=48000:d=30".to_owned();
            ["-f", "lavfi", "-i", &video, "-f", "lavfi", "-i", &sound].map(str::to_owned).to_vec()
        }

        /// [`film`] in Steam's layout.
        pub(crate) async fn footage(root: &Path, paths: &FfmpegPaths) -> SessionDetail {
            footage_of(film(), root, paths).await
        }

        /// [`film`] in Nightcap's layout: every Track has the beeps.
        pub(crate) async fn footage_with_tracks(root: &Path, paths: &FfmpegPaths) -> SessionDetail {
            let mut args = film();
            args.extend(["-map", "0:v"].map(str::to_owned));
            args.extend(["-map", "1:a"].map(str::to_owned).into_iter().cycle().take(2 * 5));
            SessionDetail { separate_tracks: true, ..footage_of(args, root, paths).await }
        }

        /// 30 s of `film` (ffmpeg's input arguments) in Steam's layout: ten 3 s chunks, H.264 + AAC.
        async fn footage_of(film: Vec<String>, root: &Path, paths: &FfmpegPaths) -> SessionDetail {
            let mut detail = recording(root);
            let dir = detail.summary.dir.clone();
            std::fs::remove_dir_all(&dir).unwrap();
            std::fs::create_dir_all(&dir).unwrap();
            let mpd = dir.join("out.mpd");
            // With `/` only: ffmpeg's dash muxer looks for nothing else when it takes the folder for
            // the chunks from this path, and writes them to the current folder if it finds none.
            let mpd_arg = mpd.to_str().unwrap().replace('\\', "/");
            let mut args = film;
            #[rustfmt::skip]
            args.extend([
                "-c:v", "libx264", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-crf", "5", "-c:a", "aac",
                "-f", "dash", "-seg_duration", "3", "-use_template", "1", "-use_timeline", "0",
                "-init_seg_name", "init-stream$RepresentationID$.m4s",
                "-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s",
                &mpd_arg,
            ].map(str::to_owned));
            run(paths, &args.iter().map(String::as_str).collect::<Vec<_>>()).await;
            std::fs::remove_file(mpd).unwrap();
            detail.chunks = ChunkInventory { first: 1, last: 10, count: 10, missing: vec![] };
            detail.summary.duration_s = 30.0;
            detail
        }

        /// [`film`] as one mp4 file at `out`, as a highlight clip would be.
        async fn clip_file(paths: &FfmpegPaths, out: &Path) {
            let mut args = film();
            args.extend(
                ["-c:v", "libx264", "-crf", "5", "-c:a", "aac", "-y", out.to_str().unwrap()].map(str::to_owned),
            );
            run(paths, &args.iter().map(String::as_str).collect::<Vec<_>>()).await;
        }

        /// The Original preset on this machine's ffmpeg, software encoders only.
        pub(crate) async fn real_deps(paths: FfmpegPaths) -> Deps {
            let caps = Capabilities::probe(&paths, &CancellationToken::new()).await;
            Deps { paths, caps: Arc::new(caps), backend: Backend::Software }
        }

        /// The duration of `file` as ffprobe reads it.
        pub(crate) async fn duration(paths: &FfmpegPaths, file: &Path) -> f64 {
            let mut cmd = ffmpeg::ffprobe_command(paths);
            cmd.args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]).arg(file);
            let out = ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.unwrap();
            String::from_utf8(out).unwrap().trim().parse().unwrap()
        }

        /// When the frame of `file` at `t` seconds was filmed, read from its colour (see [`footage`]).
        async fn filmed_at(paths: &FfmpegPaths, file: &Path, t: f64) -> f64 {
            let at = format!("{t:.3}");
            #[rustfmt::skip]
            let raw = run(paths, &[
                "-ss", &at, "-i", file.to_str().unwrap(), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-",
            ]).await;
            let (w, h) = SIZE;
            let mean = |plane: &[u8]| plane.iter().map(|&b| f64::from(b)).sum::<f64>() / plane.len() as f64;
            let (luma, blue) = (mean(&raw[..w * h]), mean(&raw[w * h..w * h + w * h / 4]));
            ((luma - 16.0) / 6.0).round() + ((blue - 32.0) / 9.0).round() / FPS
        }

        /// When each beep of audio stream `stream` of `file` starts, in seconds of `file`.
        async fn beeps(paths: &FfmpegPaths, file: &Path, stream: usize) -> Vec<f64> {
            const RATE: f64 = 8000.0;
            let stream = format!("0:a:{stream}");
            #[rustfmt::skip]
            let raw = run(paths, &[
                "-i", file.to_str().unwrap(), "-map", &stream, "-ac", "1", "-ar", "8000", "-f", "s16le", "-",
            ]).await;
            let loud: Vec<bool> =
                raw.as_chunks::<2>().0.iter().map(|&b| i16::from_le_bytes(b).unsigned_abs() > 3000).collect();
            let mut starts = Vec::new();
            let mut quiet_since = 0;
            for (i, &l) in loud.iter().enumerate() {
                if !l {
                    continue;
                }
                // A beep starts after at least half a second of silence.
                if i - quiet_since > (RATE / 2.0) as usize || starts.is_empty() && i == quiet_since {
                    starts.push(i as f64 / RATE);
                }
                quiet_since = i;
            }
            starts
        }

        /// What ffprobe says of each audio stream of `file` for `entries`, such as `duration`.
        async fn audio_streams(paths: &FfmpegPaths, file: &Path, entries: &str) -> Vec<String> {
            let mut cmd = ffmpeg::ffprobe_command(paths);
            cmd.args(["-v", "error", "-select_streams", "a", "-of", "csv=p=0", "-show_entries"])
                .arg(format!("stream={entries}"))
                .arg(file);
            let out = ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.unwrap();
            String::from_utf8(out).unwrap().lines().map(str::to_owned).collect()
        }

        /// The beeps of the clip `file`, after checking that it has Tracks if `tracks`, else one sound; that all of
        /// its sound is `want` seconds long; and that the Tracks beep with the Mix.
        async fn beeps_of_all(paths: &FfmpegPaths, file: &Path, tracks: bool, want: f64) -> Vec<f64> {
            assert_eq!(has_tracks(paths, file, &CancellationToken::new()).await.unwrap(), tracks);
            let lengths: Vec<f64> =
                audio_streams(paths, file, "duration").await.iter().map(|s| s.parse().unwrap()).collect();
            assert_eq!(lengths.len(), if tracks { 5 } else { 1 });
            assert!((lengths[0] - want).abs() <= 1.0 / FPS, "{lengths:?} s of sound, want {want} s");
            assert!(lengths.iter().all(|s| (s - lengths[0]).abs() < 0.001), "sounds of other lengths: {lengths:?} s");
            let mix = beeps(paths, file, 0).await;
            for stream in 1..lengths.len() {
                let track = beeps(paths, file, stream).await;
                let together = track.len() == mix.len() && track.iter().zip(&mix).all(|(t, m)| (t - m).abs() < 0.002);
                assert!(together, "stream {stream} beeps at {track:?} s, the Mix at {mix:?} s");
            }
            mix
        }

        /// Exports the highlight clip of `segments` from [`footage`] and from [`footage_with_tracks`] and
        /// checks it: its length is the segments' less a crossfade per join, the picture after each
        /// crossfade is the right moment of its segment, and every beep heard outside the crossfades is on
        /// a frame filmed on a whole second, so the sound stays in sync after each join. All within a
        /// frame, and the same for every Track.
        async fn check_clip(segments: &[Segment]) {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            check_clip_of(footage(root.path(), &paths).await, segments, &paths).await;
            check_clip_of(footage_with_tracks(root.path(), &paths).await, segments, &paths).await;
        }

        async fn check_clip_of(detail: SessionDetail, segments: &[Segment], paths: &FfmpegPaths) {
            let root = tempfile::tempdir().unwrap();
            let deps = real_deps(paths.clone()).await;
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
            export(&deps, &detail, &req, &job(root.path())).await.unwrap();

            let frame = 1.0 / FPS;
            let fade = export::CROSSFADE_S;
            let length: f64 = segments.iter().map(|s| s.end_s - s.start_s).sum();
            let want = length - fade * (segments.len() - 1) as f64;
            let got = duration(paths, &out).await;
            assert!((got - want).abs() <= frame, "{got} s long, want {want} s");

            // Where each segment starts in the clip, and where it ends.
            let mut starts = vec![0.0];
            for s in &segments[..segments.len() - 1] {
                starts.push(starts.last().unwrap() + s.end_s - s.start_s - fade);
            }
            assert!((filmed_at(paths, &out, 0.0).await - segments[0].start_s).abs() <= frame);
            for (k, (s, &at)) in segments.iter().zip(&starts).enumerate().skip(1) {
                let after_fade = fade + 0.1;
                let filmed = filmed_at(paths, &out, at + after_fade).await;
                let want = s.start_s + after_fade;
                assert!((filmed - want).abs() <= frame + 1e-6, "segment {k}: filmed at {filmed} s, want {want} s");
            }

            let heard = beeps_of_all(paths, &out, detail.separate_tracks, want).await;
            let in_fade = |t: f64| starts[1..].iter().any(|&at| t >= at - frame && t <= at + fade + frame);
            for (k, (s, &at)) in segments.iter().zip(&starts).enumerate() {
                let end = at + s.end_s - s.start_s;
                let beeps: Vec<f64> = heard.iter().copied().filter(|&t| t > at && t < end && !in_fade(t)).collect();
                assert!(!beeps.is_empty(), "segment {k} ({at}–{end} s of the clip) has no beep: {heard:?}");
                for t in beeps {
                    let filmed = filmed_at(paths, &out, t + 0.01).await;
                    let off = filmed - filmed.round();
                    assert!(off.abs() <= frame + 1e-6, "segment {k}: beep at {t} s is on a frame filmed at {filmed} s");
                }
            }
        }

        #[tokio::test]
        async fn a_one_segment_highlight_clip_is_that_segment() {
            check_clip(&[Segment { start_s: 2.25, end_s: 8.0 }]).await;
        }

        #[tokio::test]
        async fn a_three_segment_highlight_clip_is_all_three_joined_with_crossfades() {
            check_clip(&[
                Segment { start_s: 1.0, end_s: 4.0 },
                Segment { start_s: 8.25, end_s: 10.5 },
                Segment { start_s: 20.0, end_s: 24.5 },
            ])
            .await;
        }

        #[tokio::test]
        async fn a_two_segment_highlight_clip_is_both_segments_joined_with_a_crossfade() {
            check_clip(&[Segment { start_s: 2.0, end_s: 5.0 }, Segment { start_s: 10.5, end_s: 14.0 }]).await;
        }

        #[tokio::test]
        async fn a_highlight_clip_of_five_segments_is_all_of_them_joined_with_crossfades() {
            // The third and fourth end with a 3 s chunk, whose sound is a little shorter than its picture.
            check_clip(&[
                Segment { start_s: 0.5, end_s: 2.5 },
                Segment { start_s: 4.0, end_s: 6.75 },
                Segment { start_s: 9.5, end_s: 12.0 },
                Segment { start_s: 15.25, end_s: 18.0 },
                Segment { start_s: 25.0, end_s: 28.5 },
            ])
            .await;
        }

        /// 12 s of a recording of Nightcap's as `spec` says, by default with a tone per Track.
        fn nightcap(paths: &FfmpegPaths, root: &Path, spec: nightcap::Spec) -> SessionDetail {
            let made = nightcap::make(&paths.ffmpeg, &root.join("nightcap"), spec);
            let mut detail = recording(root);
            detail.summary.dir = made.dir;
            detail.chunks = ChunkInventory { first: 1, last: 4, count: 4, missing: vec![] };
            detail.separate_tracks = true;
            detail
        }

        /// The levels of the tones of Game, Mic, Voice and Other in `samples`, in dB.
        fn levels(samples: &[f32]) -> [f64; 4] {
            nightcap::Track::ALL.map(|t| nightcap::level_db(samples, t.tone_hz()))
        }

        /// [`levels`] near the start and near the end of audio stream `stream` of `clip`: apart, as a tone's phase
        /// jumps at a join.
        fn levels_at_both_ends(paths: &FfmpegPaths, clip: &Path, stream: usize) -> [[f64; 4]; 2] {
            let samples = nightcap::stream_samples(&paths.ffmpeg, clip, stream);
            let s = nightcap::SAMPLE_RATE as usize;
            [levels(&samples[s / 2..5 * s / 2]), levels(&samples[samples.len() - 5 * s / 2..samples.len() - s / 2])]
        }

        /// Checks that `clip` has Tracks, each with its own tone alone, and all of them in its Mix, at the -18 dB they
        /// were recorded with. `silent`: a Track that has none.
        async fn check_tracks(paths: &FfmpegPaths, clip: &Path, silent: Option<nightcap::Track>) {
            assert!(has_tracks(paths, clip, &CancellationToken::new()).await.unwrap(), "{} has none", clip.display());
            for stream in 0..5 {
                for got in levels_at_both_ends(paths, clip, stream) {
                    for (track, db) in nightcap::Track::ALL.into_iter().zip(got) {
                        // The Mix is the first, and Game, the first Track, stream 2 of a Recording.
                        let there = (stream == 0 || usize::from(track.stream()) == stream + 1) && silent != Some(track);
                        let right = if there { (db + 18.0).abs() < 1.0 } else { db < -60.0 };
                        assert!(right, "{track:?} in stream {stream} of {}: {db} dB", clip.display());
                    }
                }
            }
        }

        const ONE: [Segment; 1] = [Segment { start_s: 1.0, end_s: 8.0 }];
        const TWO_SHORT: [Segment; 2] = [Segment { start_s: 1.0, end_s: 4.0 }, Segment { start_s: 6.0, end_s: 9.5 }];

        #[tokio::test]
        async fn every_clip_of_a_recording_of_nightcaps_has_its_mix_and_its_tracks_as_recorded() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let deps = real_deps(paths.clone()).await;
            for (name, segments) in [("single", &ONE[..]), ("joined", &TWO_SHORT)] {
                let target = Target::Folder { dir: root.path(), name: Some(name) };
                let exported = Request { segments, opts: opts(VideoCodec::H264), target };
                let out = root.path().join(format!("{name} highlight.mp4"));
                let highlight = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                for req in [exported, highlight] {
                    let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                    assert_eq!(clip.sound, LoggedSound::Tracks);
                    check_tracks(&paths, &clip.result.path, None).await;
                }
            }
        }

        #[tokio::test]
        async fn a_recording_without_a_microphone_gives_a_clip_with_a_silent_mic() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let sounds = nightcap::Sounds { mic: nightcap::Sound::Silence, ..Default::default() };
            let detail = nightcap(&paths, root.path(), nightcap::Spec { sounds, ..Default::default() });
            let deps = real_deps(paths.clone()).await;
            for segments in [&ONE[..], &TWO_SHORT] {
                let out = root.path().join("clip.mp4");
                let req = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                check_tracks(&paths, &out, Some(nightcap::Track::Mic)).await;
            }
        }

        #[tokio::test]
        async fn every_sound_of_a_clip_with_tracks_is_48_khz_stereo_at_128_kbit() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            // Noise, which takes every bit it is given.
            let noise = |seed: u8| nightcap::Sound::Lavfi(format!("anoisesrc=a=0.2:r=48000:seed={seed}"));
            let sounds = nightcap::Sounds { game: noise(1), mic: noise(2), voice: noise(3), other: noise(4) };
            let detail = nightcap(&paths, root.path(), nightcap::Spec { sounds, ..Default::default() });
            let deps = real_deps(paths.clone()).await;
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
            export(&deps, &detail, &req, &job(root.path())).await.unwrap();
            let streams = audio_streams(&paths, &out, "sample_rate,channels,bit_rate").await;
            assert_eq!(streams.len(), 5);
            for stream in streams {
                let bits: f64 = stream.strip_prefix("48000,2,").expect(&stream).parse().unwrap();
                assert!((bits / 128_000.0 - 1.0).abs() < 0.05, "{bits} bit/s");
            }
        }

        /// Everyone who gets the file can read its tags. Only the names of its streams say what it holds.
        #[tokio::test]
        async fn a_clip_with_tracks_has_no_other_tag_than_one_without() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let tracks = nightcap(&paths, root.path(), nightcap::Spec::default());
            let mix = SessionDetail { separate_tracks: false, ..tracks.clone() };
            let deps = real_deps(paths.clone()).await;
            let mut tags = Vec::new();
            for detail in [tracks, mix] {
                let out = root.path().join("clip.mp4");
                let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
                export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                let mut cmd = ffmpeg::ffprobe_command(&paths);
                cmd.args(["-v", "error", "-show_entries", "format_tags", "-of", "default=nw=1"]).arg(&out);
                let out = ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.unwrap();
                tags.push(String::from_utf8(out).unwrap());
            }
            assert!(tags[0].contains("title=Ace"), "{}", tags[0]);
            assert_eq!(tags[0], tags[1]);
        }

        #[tokio::test]
        async fn a_size_limited_clip_with_tracks_stays_below_its_limit() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            // Noise, which takes every bit it is given, and a picture big enough to take its share too.
            let noise = |seed: u8| nightcap::Sound::Lavfi(format!("anoisesrc=a=0.2:r=48000:seed={seed}"));
            let sounds = nightcap::Sounds { game: noise(1), mic: noise(2), voice: noise(3), other: noise(4) };
            let spec = nightcap::Spec { sounds, chunks: 28, width: 640, height: 360, ..Default::default() };
            let mut detail = nightcap(&paths, root.path(), spec);
            detail.chunks = ChunkInventory { first: 1, last: 28, count: 28, missing: vec![] };
            detail.summary.duration_s = 84.0;
            let deps = real_deps(paths.clone()).await;
            let out = root.path().join("clip.mp4");
            // The Discord preset.
            let discord = EncodeOpts {
                codec: VideoCodec::H264,
                max_height: Some(720),
                fps: Some(60),
                crop_16x9: false,
                target: Quality::MaxSizeMb { mb: 10 },
            };
            let request =
                |segments| Request { segments, opts: discord, target: Target::File { path: &out, title: "Ace" } };

            // 1:20 is the longest there is for 10 MB with 640 kbit/s of sound.
            let longer = [Segment { start_s: 0.0, end_s: 81.0 }];
            let refused = export(&deps, &detail, &request(&longer), &job(root.path())).await;
            assert!(matches!(refused, Err(AppError::Refused(_))));
            let longest = [Segment { start_s: 0.0, end_s: 80.0 }];
            let clip = export(&deps, &detail, &request(&longest), &job(root.path())).await.unwrap();
            assert_eq!(audio_streams(&paths, &out, "codec_name").await, ["aac"; 5]);
            assert_eq!(clip.sound, LoggedSound::Tracks);
            assert!(clip.result.size_bytes < 10_000_000, "{} bytes", clip.result.size_bytes);
        }

        /// As Nightcap's in a format that isn't known: the streams are there, but what they hold isn't.
        #[tokio::test]
        async fn a_recording_without_separate_tracks_gives_a_clip_with_one_sound() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let made = nightcap(&paths, root.path(), nightcap::Spec::default());
            let detail = SessionDetail { separate_tracks: false, ..made };
            let deps = real_deps(paths.clone()).await;
            for segments in [&ONE[..], &TWO_SHORT] {
                let out = root.path().join("clip.mp4");
                let req = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                assert_eq!(export(&deps, &detail, &req, &job(root.path())).await.unwrap().sound, LoggedSound::Mix);
                assert_eq!(audio_streams(&paths, &out, "codec_name").await, ["aac"]);
                let got = levels_at_both_ends(&paths, &out, 0);
                assert!(got.iter().flatten().all(|db| (db + 18.0).abs() < 1.0), "{segments:?}: {got:?}");
            }
        }

        /// The init file (`None`) or a chunk of the Voice Track of `detail`'s recording.
        fn voice(detail: &SessionDetail, chunk: Option<u32>) -> PathBuf {
            use steamreplay_core::media::chunks::{stream_chunk, stream_init};
            let stream = nightcap::Track::Voice.stream();
            detail.summary.dir.join(chunk.map_or_else(|| stream_init(stream), |n| stream_chunk(stream, n)))
        }

        /// Checks that `clip` says that it had to do without Tracks, and that it is one with one sound: the full Mix.
        async fn check_mix_alone(paths: &FfmpegPaths, clip: &Clip, what: &str) {
            assert_eq!(clip.sound, LoggedSound::TracksUnreadable, "{what}");
            let file = &clip.result.path;
            assert!(!has_tracks(paths, file, &CancellationToken::new()).await.unwrap(), "{what}");
            assert_eq!(audio_streams(paths, file, "codec_name").await, ["aac"], "{what}");
            let got = levels_at_both_ends(paths, file, 0);
            assert!(got.iter().flatten().all(|db| (db + 18.0).abs() < 1.0), "{what}: {got:?}");
        }

        /// Chunk 3 is in the single cut, and in the second segment of the joined ones only.
        #[tokio::test]
        async fn a_track_that_cannot_be_read_gives_a_clip_with_the_mix_alone() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let deps = real_deps(paths.clone()).await;
            type Damage = fn(&SessionDetail);
            let damages: [(&str, Damage); 7] = [
                ("a broken init file", |d| std::fs::write(voice(d, None), "nothing to play").unwrap()),
                ("no init file", |d| std::fs::remove_file(voice(d, None)).unwrap()),
                ("a broken chunk", |d| std::fs::write(voice(d, Some(3)), "nothing to play").unwrap()),
                ("an empty chunk", |d| std::fs::write(voice(d, Some(3)), "").unwrap()),
                ("half a chunk", |d| {
                    let whole = std::fs::read(voice(d, Some(3))).unwrap();
                    std::fs::write(voice(d, Some(3)), &whole[..whole.len() / 2]).unwrap();
                }),
                ("no chunk", |d| std::fs::remove_file(voice(d, Some(3))).unwrap()),
                ("a chunk that is no file", |d| {
                    std::fs::remove_file(voice(d, Some(3))).unwrap();
                    std::fs::create_dir(voice(d, Some(3))).unwrap();
                }),
            ];
            for (what, damage) in damages {
                let root = tempfile::tempdir().unwrap();
                let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
                damage(&detail);
                for segments in [&ONE[..], &TWO_SHORT] {
                    let target = Target::Folder { dir: root.path(), name: Some("clip") };
                    let exported = Request { segments, opts: opts(VideoCodec::H264), target };
                    let out = root.path().join("highlight.mp4");
                    let highlight = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                    for req in [exported, highlight] {
                        let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                        check_mix_alone(&paths, &clip, &format!("{what}, {} segments", segments.len())).await;
                    }
                }
            }
        }

        /// With the Mix alone, the sound counts 160 kbit/s: 100 s fit 10 MB, which is too long with Tracks.
        #[tokio::test]
        async fn a_size_limited_clip_without_its_tracks_counts_the_mix_alone() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let mut detail = nightcap(&paths, root.path(), nightcap::Spec { chunks: 35, ..Default::default() });
            detail.chunks = ChunkInventory { first: 1, last: 35, count: 35, missing: vec![] };
            detail.summary.duration_s = 105.0;
            std::fs::write(voice(&detail, Some(3)), "nothing to play").unwrap();
            let deps = real_deps(paths.clone()).await;
            let out = root.path().join("clip.mp4");
            let limit = EncodeOpts { target: Quality::MaxSizeMb { mb: 10 }, ..opts(VideoCodec::H264) };
            let single = [Segment { start_s: 0.0, end_s: 100.0 }];
            let joined = [Segment { start_s: 0.0, end_s: 50.0 }, Segment { start_s: 52.0, end_s: 102.0 }];
            for segments in [&single[..], &joined] {
                let req = Request { segments, opts: limit, target: Target::File { path: &out, title: "Ace" } };
                let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                assert_eq!(clip.sound, LoggedSound::TracksUnreadable);
                assert_eq!(audio_streams(&paths, &out, "codec_name").await, ["aac"]);
                assert!(clip.result.size_bytes < 10_000_000, "{} bytes", clip.result.size_bytes);
            }
        }

        #[tokio::test]
        async fn a_broken_chunk_outside_the_clip_costs_it_nothing() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            std::fs::write(voice(&detail, Some(4)), "nothing to play").unwrap();
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
            let clip = export(&real_deps(paths.clone()).await, &detail, &req, &job(root.path())).await.unwrap();
            assert_eq!(clip.sound, LoggedSound::Tracks);
            check_tracks(&paths, &out, None).await;
        }

        /// What else goes wrong ends the export as it would without Tracks.
        #[tokio::test]
        async fn other_failures_are_not_taken_for_a_broken_track() {
            use steamreplay_core::media::chunks::{stream_chunk, stream_init};
            let Some(paths) = ffmpeg_or_skip() else { return };
            let deps = real_deps(paths.clone()).await;
            type Damage = fn(&Path, &Path);
            type Expected = fn(&AppError) -> bool;
            let gone: Expected = |e| matches!(e, AppError::NotFound(_));
            let failures: [(&str, Damage, Expected); 4] = [
                (
                    "footage deleted",
                    |dir, _| (0..6).for_each(|k| std::fs::remove_file(dir.join(stream_chunk(k, 3))).unwrap()),
                    gone,
                ),
                (
                    "a broken picture",
                    |dir, _| std::fs::write(dir.join(stream_init(0)), "nothing to play").unwrap(),
                    |e| matches!(e, AppError::Ffmpeg(_)),
                ),
                (
                    "a broken Mix",
                    |dir, _| std::fs::write(dir.join(stream_init(1)), "nothing to play").unwrap(),
                    |e| matches!(e, AppError::Ffmpeg(_)),
                ),
                (
                    // Stands for a full drive, too: the chunk can be read, but its copy not be written.
                    "no place for the copy",
                    |_, job| {
                        for input in ["", "input0", "input1"] {
                            std::fs::create_dir_all(job.join(input).join(stream_chunk(4, 1))).unwrap();
                            std::fs::create_dir_all(job.join(input).join(stream_chunk(4, 3))).unwrap();
                        }
                    },
                    |e| matches!(e, AppError::Io(_)),
                ),
            ];
            for (what, damage, expected) in failures {
                for segments in [&ONE[..], &TWO_SHORT] {
                    let root = tempfile::tempdir().unwrap();
                    let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
                    let job = job(root.path());
                    damage(&detail.summary.dir, &job.dir);
                    let out = root.path().join("clip.mp4");
                    let req = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                    let e = export(&deps, &detail, &req, &job).await.expect_err(what);
                    assert!(expected(&e), "{what}: {e:?}");
                    assert!(!out.exists() && !job.dir.exists(), "{what}");
                }
            }
        }

        /// The footage is deleted after the picture was copied, before the Tracks are.
        #[tokio::test]
        async fn footage_deleted_while_it_is_copied_fails_the_export() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let dir = detail.summary.dir.clone();
            // 4 files of 6 streams are the first half: at 0.2 the picture and the Mix are copied.
            let progress = Arc::new(move |f: f64| {
                if f > 0.2 && dir.exists() {
                    std::fs::remove_dir_all(&dir).unwrap();
                }
            });
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
            let job = Job { progress, ..job(root.path()) };
            let e = export(&real_deps(paths).await, &detail, &req, &job).await.unwrap_err();
            assert!(matches!(e, AppError::NotFound(_)), "{e:?}");
        }

        #[tokio::test]
        async fn an_export_cancelled_as_it_looks_at_a_broken_track_ends_cancelled() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            std::fs::write(voice(&detail, None), "nothing to play").unwrap();
            let cancel = CancellationToken::new();
            let stop = cancel.clone();
            // The first half is the copying, which this waits for.
            let progress = Arc::new(move |f: f64| {
                if f >= 0.5 {
                    stop.cancel()
                }
            });
            let out = root.path().join("clip.mp4");
            let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
            let job = Job { progress, cancel, ..job(root.path()) };
            let e = export(&real_deps(paths).await, &detail, &req, &job).await.unwrap_err();
            assert!(matches!(e, AppError::Cancelled), "{e:?}");
            assert!(!out.exists() && !job.dir.exists());
        }

        #[cfg_attr(not(unix), ignore = "the ffmpeg without an encoder is a shell script")]
        #[tokio::test]
        async fn a_missing_encoder_fails_the_export_whether_the_tracks_can_be_read_or_not() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let script = format!(
                "case \" $* \" in *\" libx265 \"*) echo 'Unknown encoder' >&2; exit 1;; esac\nexec '{}' \"$@\"",
                paths.ffmpeg.display()
            );
            let ffmpeg = with_stub_ffmpeg::stub(root.path(), &script);
            let deps = Deps { paths: FfmpegPaths { ffmpeg, ..paths.clone() }, ..real_deps(paths).await };
            for broken in [false, true] {
                if broken {
                    std::fs::write(voice(&detail, None), "nothing to play").unwrap();
                }
                let out = root.path().join("clip.mp4");
                let req = highlight_request(&ClipRequest { out: &out, segments: &ONE, title: "Ace" });
                let e = export(&deps, &detail, &req, &job(root.path())).await.unwrap_err();
                assert!(e.full().contains("Unknown encoder"), "{e:?}");
            }
        }

        /// This machine's ffmpeg, except that its hardware encoder always fails.
        fn deps_without_gpu(paths: &FfmpegPaths, root: &Path) -> Deps {
            let script = format!(
                "case \" $* \" in *\" hevc_nvenc \"*) echo 'no device' >&2; exit 1;; esac\nexec '{}' \"$@\"",
                paths.ffmpeg.display()
            );
            let no_gpu = with_stub_ffmpeg::stub(root, &script);
            Deps {
                paths: FfmpegPaths { ffmpeg: no_gpu.clone(), ..paths.clone() },
                ..deps(no_gpu, "hevc_nvenc libx265")
            }
        }

        #[cfg_attr(not(unix), ignore = "the ffmpeg that has no GPU is a shell script")]
        #[tokio::test]
        async fn the_software_encoder_gives_a_clip_with_tracks_too_when_the_hardware_one_fails() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let deps = deps_without_gpu(&paths, root.path());
            for segments in [&ONE[..], &TWO_SHORT] {
                let out = root.path().join("clip.mp4");
                let req = highlight_request(&ClipRequest { out: &out, segments, title: "Ace" });
                let clip = export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                assert!(clip.result.fell_back);
                check_tracks(&paths, &out, None).await;
            }
        }

        #[tokio::test]
        async fn a_size_target_holds_for_the_joined_clip() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            // Noise, which takes every bit it is given.
            let picture = format!("testsrc2=s=320x180:r={FPS}:d=30,noise=alls=80:allf=t,format=yuv420p");
            let noise = ["-f", "lavfi", "-i", &picture, "-f", "lavfi", "-i", "anoisesrc=d=30:a=0.3:r=48000"];
            let detail = footage_of(noise.map(str::to_owned).to_vec(), root.path(), &paths).await;
            let deps = real_deps(paths.clone()).await;
            let out = root.path().join("out");
            // 12 s once joined. The 28 s from the first start to the last end would not fit at all.
            let segments = [
                Segment { start_s: 1.0, end_s: 5.0 },
                Segment { start_s: 10.0, end_s: 14.6 },
                Segment { start_s: 25.0, end_s: 29.0 },
            ];
            let opts = EncodeOpts { target: Quality::MaxSizeMb { mb: 1 }, ..opts(VideoCodec::H264) };
            let req = |segments| Request { segments, opts, target: Target::Folder { dir: &out, name: Some("noise") } };
            let whole = export(&deps, &detail, &req(&[Segment { start_s: 1.0, end_s: 29.0 }]), &job(root.path())).await;
            assert!(whole.unwrap_err().to_string().contains("too long for 1 MB"));
            let clip = export(&deps, &detail, &req(&segments), &job(root.path())).await.unwrap().result;
            // 1 MiB, as Discord counts: on noise, x264 ends within a percent of 1,000,000 bytes, also
            // without cuts. Far below it, the bitrate would be that of a longer clip.
            assert!((800_000..=1 << 20).contains(&clip.size_bytes), "{} bytes", clip.size_bytes);
            let got = duration(&paths, &clip.path).await;
            assert!((got - 12.0).abs() <= 1.0 / FPS, "{got} s long, want 12 s");
        }

        #[tokio::test]
        async fn a_segment_shorter_than_the_crossfade_is_cut_in_without_one() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let deps = real_deps(paths.clone()).await;
            for tracks in [false, true] {
                let detail = match tracks {
                    false => footage(root.path(), &paths).await,
                    true => footage_with_tracks(root.path(), &paths).await,
                };
                let out = root.path().join("clip.mp4");
                let segments = [Segment { start_s: 2.0, end_s: 2.2 }, Segment { start_s: 10.5, end_s: 12.5 }];
                let req = highlight_request(&ClipRequest { out: &out, segments: &segments, title: "Ace" });
                export(&deps, &detail, &req, &job(root.path())).await.unwrap();
                let got = duration(&paths, &out).await;
                assert!((got - 2.2).abs() <= 1.0 / FPS, "{got} s long, want 2.2 s");
                let filmed = filmed_at(&paths, &out, 0.3).await;
                assert!((filmed - 10.6).abs() <= 1.0 / FPS + 1e-6, "filmed at {filmed} s, want 10.6 s");
                // Those of 11 and 12 s; `beeps` tells none that the clip starts with.
                let heard = beeps_of_all(&paths, &out, tracks, 2.2).await;
                let right = heard.len() == 2 && heard.iter().zip([0.7, 1.7]).all(|(t, at)| (t - at).abs() < 0.03);
                assert!(right, "beeps at {heard:?} s");
            }
        }

        #[tokio::test]
        async fn joining_ranges_of_clip_files_makes_one_clip_with_crossfades() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let deps = real_deps(paths.clone()).await;
            let clips = [root.path().join("h1.mp4"), root.path().join("h2.mp4")];
            clip_file(&paths, &clips[0]).await;
            std::fs::copy(&clips[0], &clips[1]).unwrap();
            // 1–4 s of the first clip, then 17–21 s of the second.
            let range = |clip, start_s, duration_s| JoinInput::of_file(clip, ClipSound::Mix, start_s, duration_s);
            let inputs = [range(&clips[0], 1.0, 3.0), range(&clips[1], 17.0, 4.0)];
            let out = root.path().join("gag/video.mp4");
            let done = join(&deps, &inputs, ClipSound::Mix, "Gag", &out, &job(root.path())).await.unwrap();
            assert_eq!((done.encoder.as_str(), done.fell_back), ("libx265", false));
            let got = duration(&paths, &out).await;
            assert!((got - 6.7).abs() <= 1.0 / FPS, "{got} s long, want 6.7 s");
            assert!((filmed_at(&paths, &out, 0.0).await - 1.0).abs() <= 1.0 / FPS + 1e-6);
            let filmed = filmed_at(&paths, &out, 2.7 + 0.4).await;
            assert!((filmed - 17.4).abs() <= 1.0 / FPS + 1e-6, "filmed at {filmed} s, want 17.4 s");
            for t in beeps(&paths, &out, 0).await.into_iter().filter(|&t| !(2.65..=3.05).contains(&t)) {
                let filmed = filmed_at(&paths, &out, t + 0.01).await;
                assert!((filmed - filmed.round()).abs() <= 1.0 / FPS + 1e-6, "beep at {t} s filmed at {filmed} s");
            }
        }

        #[tokio::test]
        async fn joining_whole_clip_files_crossfades_each_join_whatever_their_timebases_and_rates() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let deps = real_deps(paths.clone()).await;
            // Three clips of 4 s each, as a gag with three kept members has.
            // Clips made at different times can differ in timebase and frame rate (found with real clips,
            // 1/15360 and 1/60000, 120 and 59.94 fps): xfade refuses to join those as they are.
            let mut clips = Vec::new();
            for (n, timescale, rate) in [(1, "15360", "20"), (2, "60000", "25"), (3, "15360", "20")] {
                let clip = root.path().join(format!("h{n}.mp4"));
                let mut args = film();
                args.extend(
                    ["-t", "4", "-r", rate, "-c:v", "libx264", "-crf", "5", "-video_track_timescale", timescale]
                        .map(str::to_owned),
                );
                args.extend(["-c:a", "aac"].map(str::to_owned));
                args.extend(["-y".to_owned(), clip.to_str().unwrap().to_owned()]);
                run(&paths, &args.iter().map(String::as_str).collect::<Vec<_>>()).await;
                clips.push(clip);
            }
            let out = root.path().join("gag/video.mp4");
            let done = join_clips(&deps, &clips, "Gag", &out, &job(root.path())).await.unwrap();
            assert_eq!((done.encoder.as_str(), done.fell_back), ("libx265", false));
            // Two crossfades of 0.3 s: 12 s less 0.6 s.
            let got = duration(&paths, &out).await;
            assert!((got - 11.4).abs() <= 2.0 / FPS, "{got} s long, want 11.4 s");
        }

        /// The clips of `members`, each a Recording and the range of it, as Highlights have them.
        async fn member_clips(deps: &Deps, root: &Path, members: &[(&SessionDetail, Segment)]) -> Vec<PathBuf> {
            let mut clips = Vec::new();
            for (n, (detail, segment)) in members.iter().enumerate() {
                let out = root.join(format!("h{n}.mp4"));
                let req = highlight_request(&ClipRequest {
                    out: &out,
                    segments: std::slice::from_ref(segment),
                    title: "Ace",
                });
                export(deps, detail, &req, &job(root)).await.unwrap();
                clips.push(out);
            }
            clips
        }

        const MEMBERS: [Segment; 3] = [
            Segment { start_s: 0.5, end_s: 4.0 },
            Segment { start_s: 4.5, end_s: 7.5 },
            Segment { start_s: 8.0, end_s: 11.5 },
        ];

        #[tokio::test]
        async fn a_gag_video_has_every_track_when_all_its_clips_have_them() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let deps = real_deps(paths.clone()).await;
            let clips = member_clips(&deps, root.path(), &MEMBERS.map(|s| (&detail, s))).await;
            let out = root.path().join("gag.mp4");
            join_clips(&deps, &clips, "Gag", &out, &job(root.path())).await.unwrap();
            check_tracks(&paths, &out, None).await;
        }

        #[tokio::test]
        async fn a_gag_video_has_the_mix_alone_when_a_clip_has_no_tracks() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let tracks = nightcap(&paths, root.path(), nightcap::Spec::default());
            let mix = SessionDetail { separate_tracks: false, ..tracks.clone() };
            let deps = real_deps(paths.clone()).await;
            // The one without comes first, in the middle and last, and then none has Tracks.
            for with in [[false, true, true], [true, false, true], [true, true, false], [false; 3]] {
                let members = [0, 1, 2].map(|n| (if with[n] { &tracks } else { &mix }, MEMBERS[n]));
                let clips = member_clips(&deps, root.path(), &members).await;
                let out = root.path().join("gag.mp4");
                join_clips(&deps, &clips, "Gag", &out, &job(root.path())).await.unwrap();
                assert_eq!(audio_streams(&paths, &out, "codec_name").await, ["aac"], "{with:?}");
                let got = levels_at_both_ends(&paths, &out, 0);
                assert!(got.iter().flatten().all(|db| (db + 18.0).abs() < 1.0), "{with:?}: {got:?}");
            }
        }

        #[tokio::test]
        async fn every_sound_of_a_gag_video_is_as_long_as_it_and_in_time_also_after_a_clip_too_short_to_fade() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let one_sound = footage(&root.path().join("steam"), &paths).await;
            let tracks = footage_with_tracks(&root.path().join("nightcap"), &paths).await;
            let deps = real_deps(paths.clone()).await;
            // The second is cut in without a crossfade on either side, the last fades in over 0.3 s.
            let ranges = [(1.5, 4.5), (8.4, 8.6), (10.5, 13.5), (20.5, 22.5)];
            let ranges = ranges.map(|(start_s, end_s)| Segment { start_s, end_s });
            for last in [&tracks, &one_sound] {
                let details = [&tracks, &tracks, &tracks, last];
                let members: Vec<_> = details.into_iter().zip(ranges).collect();
                let clips = member_clips(&deps, root.path(), &members).await;
                let out = root.path().join("gag.mp4");
                join_clips(&deps, &clips, "Gag", &out, &job(root.path())).await.unwrap();
                let got = duration(&paths, &out).await;
                assert!((got - 7.9).abs() <= 2.0 / FPS, "{got} s long, want 7.9 s");
                let heard = beeps_of_all(&paths, &out, last.separate_tracks, got).await;
                // Where each clip starts in the video.
                let mut want = Vec::new();
                for ((clip, range), at) in clips.iter().zip(ranges).zip([0.0, 3.0, 3.2, 5.9]) {
                    // Without the short one's, which has no beep and no frame at that time.
                    if range.end_s - range.start_s > 1.0 {
                        want.extend(beeps(&paths, clip, 0).await.into_iter().map(|t| at + t));
                        let filmed = filmed_at(&paths, &out, at + 0.4).await;
                        let right = range.start_s + 0.4;
                        assert!((filmed - right).abs() <= 1.0 / FPS + 1e-6, "filmed at {filmed} s, want {right} s");
                    }
                }
                assert_eq!(want.len(), 8, "{want:?}");
                let right = heard.len() == want.len() && heard.iter().zip(&want).all(|(t, at)| (t - at).abs() < 0.005);
                assert!(right, "beeps at {heard:?} s, want {want:?} s");
            }
        }

        #[cfg_attr(not(unix), ignore = "the ffmpeg that has no GPU is a shell script")]
        #[tokio::test]
        async fn the_software_encoder_gives_a_gag_video_with_tracks_too_when_the_hardware_one_fails() {
            let Some(paths) = ffmpeg_or_skip() else { return };
            let root = tempfile::tempdir().unwrap();
            let detail = nightcap(&paths, root.path(), nightcap::Spec::default());
            let deps = deps_without_gpu(&paths, root.path());
            let clips = member_clips(&deps, root.path(), &MEMBERS.map(|s| (&detail, s))).await;
            let out = root.path().join("gag.mp4");
            let done = join_clips(&deps, &clips, "Gag", &out, &job(root.path())).await.unwrap();
            assert!(done.fell_back);
            check_tracks(&paths, &out, None).await;
        }
    }

    #[test]
    fn the_folder_check_tells_a_folder_from_a_missing_one_and_a_file() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("clips.txt");
        std::fs::write(&file, b"").unwrap();
        assert_eq!(check_folder(root.path()), ExportFolder::Ready);
        assert_eq!(check_folder(&root.path().join("gone/deeper")), ExportFolder::Missing);
        assert_eq!(check_folder(&file), ExportFolder::NotAFolder);
        assert_eq!(check_folder(&file.join("inside")), ExportFolder::NotAFolder);
        assert_eq!(check_folder(Path::new("clips")), ExportFolder::Relative);
    }

    #[test]
    fn a_failed_export_is_told_plainly() {
        let root = tempfile::tempdir().unwrap();
        let there = root.path();
        let file = root.path().join("clips.txt");
        std::fs::write(&file, b"").unwrap();
        let say = |e, dir: &Path| plain_error(e, dir).to_string();
        let raw = || AppError::Io("/x/v.mp4: Permission denied (os error 13)".into());
        let told = say(raw(), there);
        assert!(told.contains(&there.display().to_string()) && told.contains("free space"), "{told}");
        assert!(!told.contains("os error"), "{told}");
        let failed = Message::new("libx264 failed (exit status: 1)", "Error opening output /x/a.part.mp4");
        let told = plain_error(AppError::Ffmpeg(failed), there);
        assert!(told.to_string().starts_with("ffmpeg couldn't write the clip."), "{told}");
        assert!(!told.to_string().contains("part.mp4"), "{told}");
        let details = told.details().unwrap();
        assert!(details.contains("exit status: 1") && details.contains("a.part.mp4"), "{details}");
        assert!(say(raw(), &there.join("gone")).contains("is not there"));
        assert!(say(raw(), &file).contains("is a file, not a folder"));
        // What is already plain stays as it is.
        for plain in [
            AppError::Refused("the selection is too long for 1 MB (0 kbit/s video); shorten it".into()),
            AppError::Refused("this ffmpeg has no Hevc encoder".into()),
            AppError::NotFound("the selection crosses a gap in the recording".into()),
        ] {
            let before = plain.to_string();
            assert_eq!(say(plain, there), before);
        }
        assert!(matches!(plain_error(AppError::Cancelled, there), AppError::Cancelled));
    }

    #[test]
    fn a_highlight_clip_is_cut_exactly_with_the_original_preset() {
        let root = tempfile::tempdir().unwrap();
        let detail = recording(root.path());
        let deps = deps(PathBuf::from("ffmpeg"), "hevc_nvenc libx265");
        let req = Request {
            segments: &[Segment { start_s: 1.5, end_s: 7.2 }],
            opts: export::ORIGINAL_OPTS,
            target: Target::File { path: Path::new("clip.mp4"), title: "t" },
        };
        let snap = snap(&detail, 1.5, 7.2).unwrap();
        let enc = encoding(&deps, req.opts, source_size(&detail), clip_sound(&detail)).unwrap();
        let range = cut(&snap, 1.5, 7.2, &req.opts);
        assert_eq!(
            (enc.choice.encoder.as_str(), enc.fallback.map(|f| f.encoder)),
            ("hevc_nvenc", Some("libx265".into()))
        );
        assert_eq!(enc.opts, export::ORIGINAL_OPTS);
        assert_eq!((range.actual_in_s, range.actual_out_s), (1.5, 7.2));
        assert!((range.offset_s - 1.5).abs() < 1e-9 && (range.duration_s - 5.7).abs() < 1e-9);
    }
}
