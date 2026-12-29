//! Clip jobs: one Rust job per Highlight publish ([`publish`]) and per export-queue job ([`queue`]).
//! A job runs its steps in order (export the clip, keep the record, upload, store the link), reads
//! what is stored again between steps, and reports one [`JobEvent`] type for every kind of job. The
//! TS stores only display the events.
//!
//! Everything a job needs comes in as arguments ([`Ctx`], an [`Exporter`], a Fireshare [`Client`]),
//! so tests run jobs on a temporary data folder with a stub exporter and the Fireshare test server.

pub mod gag_video;
pub mod publish;
pub mod queue;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::NaiveDateTime;
use futures_util::future::BoxFuture;
use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::fireshare::{Client, ClipFacts, FireshareOptions, UploadResult, you};
use crate::media::clip_export::{self, Clip, Request};
use crate::media::export::{ExportResult, Exported};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{HighlightRecord, moved_segments};
use steamreplay_core::media::ffmpeg::{FfmpegPaths, ProgressFn};
use steamreplay_core::steam::recordings::{self, SessionDetail};
use steamreplay_core::tracks;

/// The step a job is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum JobPhase {
    /// Exporting the clip: a Highlight's clip while it is saved, or the export panel's clip.
    Export,
    /// Uploading the clip to Fireshare.
    Upload,
}

/// What a job reports. `running` comes any number of times; a job ends with exactly one of `done`,
/// `failed` or `cancelled`.
// Each event is built once and sent at once; boxing the record would only make it harder to match on.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JobEvent {
    /// The job is in `phase`, `fraction` (0 to 1) of the way through it.
    Running {
        phase: JobPhase,
        #[specta(type = specta_typescript::Number)]
        fraction: f64,
        /// The clip an export-queue job exported, said once as its upload starts.
        #[serde(skip_serializing_if = "Option::is_none")]
        exported: Option<PathBuf>,
    },
    /// The clip was exported with the Mix alone, as a Track of its Recording couldn't be read. Said once, before the
    /// job ends or goes on.
    TracksUnreadable,
    /// The job ended well.
    Done {
        /// A Highlight publish: the record as stored at the end (`None` if it is gone).
        record: Option<HighlightRecord>,
        /// The clip the job exported, if it exported one.
        export: Option<ExportResult>,
        /// The upload, if the job uploaded (or found the clip already on Fireshare).
        upload: Option<UploadResult>,
    },
    /// A step failed; the steps before it stay done.
    Failed {
        phase: JobPhase,
        error: AppError,
        /// An export-queue job whose export worked: the clip, for Retry.
        path: Option<PathBuf>,
    },
    /// The job was cancelled. Steps that finished before stay done.
    Cancelled,
}

impl JobEvent {
    fn running(phase: JobPhase, fraction: f64) -> Self {
        Self::Running { phase, fraction, exported: None }
    }

    /// The end of a job that stopped in `phase` with `error`.
    pub fn stopped(phase: JobPhase, error: AppError, path: Option<PathBuf>) -> Self {
        match error {
            AppError::Cancelled => Self::Cancelled,
            error => {
                // Its details are logged as it is handed to the app.
                log::warn!("a job failed in its {phase:?} step: {error}");
                Self::Failed { phase, error, path }
            }
        }
    }
}

/// The error of an upload while Fireshare isn't connected.
fn not_connected() -> AppError {
    AppError::Fireshare("Fireshare is not connected. Connect it in Settings → Fireshare.".into())
}

/// Where a job's events go.
pub type Report = Arc<dyn Fn(JobEvent) + Send + Sync>;

/// The start of the Recording with this id ([`SessionSummary::recording_start`]), if it is on disk.
///
/// [`SessionSummary::recording_start`]: steamreplay_core::steam::recordings::SessionSummary::recording_start
pub type FindStart = Arc<dyn Fn(&str) -> Option<NaiveDateTime> + Send + Sync>;

/// What every job is given.
pub struct Ctx {
    /// The app's data folder: highlights files and export logs.
    pub data_dir: PathBuf,
    /// The job folder an export runs in; removed when the export ends.
    pub work_dir: PathBuf,
    /// The connected Fireshare server; `None` when Fireshare isn't connected.
    pub fireshare: Option<Client>,
    /// The "You are" setting.
    pub you: Arc<dyn you::Choice>,
    /// This machine's ffmpeg, by which an upload tells whether a Clip has Tracks; `None` if there is none.
    pub ffmpeg: Option<FfmpegPaths>,
    /// Asked about a Recording whose id doesn't tell its start: a saved clip.
    pub find_start: FindStart,
    pub cancel: CancellationToken,
    pub report: Report,
}

impl Ctx {
    /// Progress of `phase` as `running` events.
    fn progress(&self, phase: JobPhase) -> ProgressFn {
        let report = self.report.clone();
        Arc::new(move |fraction| report(JobEvent::running(phase, fraction)))
    }

    fn export_job(&self) -> clip_export::Job {
        clip_export::Job {
            dir: self.work_dir.clone(),
            progress: self.progress(JobPhase::Export),
            cancel: self.cancel.clone(),
        }
    }

    /// The server's upload options, read with [`you::options`].
    async fn upload_options(&self, client: &Client) -> AppResult<FireshareOptions> {
        self.cancellable(you::options(self.you.as_ref(), client)).await
    }

    /// What the app knows by itself of the Clip `file`, for its upload to `client`'s server: who is on its Mic
    /// (see [`Ctx::recorder_id`], also for `options`) and, from `start`, its Recording and how long after that
    /// one's start it starts, when it was recorded.
    async fn clip_facts(
        &self,
        client: &Client,
        file: &Path,
        start: Option<(&str, f64)>,
        options: Option<&FireshareOptions>,
    ) -> AppResult<ClipFacts> {
        let recorded_at = match start {
            Some((recording, start_s)) => self.recorded_at(recording, start_s).await,
            None => None,
        };
        let recorder_id = self.recorder_id(client, file, options).await?;
        Ok(ClipFacts { recorded_at, recorder_id, ..Default::default() })
    }

    /// The id `client`'s server has for the "You are" Person, by which an upload of the Clip `file` names who
    /// is on its Mic. `None`: the Clip has no Tracks, nobody is chosen, or the server doesn't list them.
    /// `options` are the server's, if the job has read them; else they are read here, for a Clip with Tracks.
    async fn recorder_id(
        &self,
        client: &Client,
        file: &Path,
        options: Option<&FireshareOptions>,
    ) -> AppResult<Option<u32>> {
        let (Some(you), Some(ffmpeg)) = (self.you.stored(), &self.ffmpeg) else { return Ok(None) };
        // A file that is gone is the upload's to report.
        if !file.is_file() || !tracks::has_tracks(ffmpeg, file, &self.cancel).await? {
            return Ok(None);
        }
        let read;
        let options = match options {
            Some(options) => options,
            None => {
                read = self.upload_options(client).await?;
                &read
            }
        };
        Ok(you::found(&you, &options.persons, client.server()).map(|you| you.person_id))
    }

    /// When a Clip of `recording` was recorded that starts `start_s` after the Recording's start, as an
    /// upload says it; `None` where that can't be known.
    async fn recorded_at(&self, recording: &str, start_s: f64) -> Option<String> {
        let start = match recordings::background_start(recording) {
            Some(start) => start,
            None => {
                let (find, id) = (self.find_start.clone(), recording.to_owned());
                blocking(move || Ok(find(&id))).await.ok()??
            }
        };
        Some(recordings::recorded_at(start, start_s))
    }

    /// `step`, or [`AppError::Cancelled`] as soon as the job is cancelled.
    async fn cancellable<T>(&self, step: impl Future<Output = AppResult<T>>) -> AppResult<T> {
        tokio::select! {
            _ = self.cancel.cancelled() => Err(AppError::Cancelled),
            r = step => r,
        }
    }
}

/// Runs filesystem work off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Io(format!("background task failed: {e}").into()))?
}

/// Writes clips. The app's is [`ClipExporter`]; tests pass a stub.
pub trait Exporter: Send + Sync {
    /// Writes the clip `req` asks for, as [`clip_export::export`] does: progress and cancelling
    /// through `job`, no output file left behind when it fails.
    fn export<'a>(&'a self, req: &'a Request<'a>, job: &'a clip_export::Job) -> BoxFuture<'a, AppResult<Clip>>;
}

/// The clip export module on one Recording with this machine's ffmpeg.
pub struct ClipExporter {
    pub deps: clip_export::Deps,
    /// The Recording as it is on disk now.
    pub detail: SessionDetail,
    /// The offset of the video time that segments are asked for and reported in. The Recording can have
    /// been trimmed since the app read it, so it may be less than `detail`'s.
    pub offset_s: f64,
}

/// Why a clip isn't exported whose footage, or a segment of it, was trimmed away. The same words as `TRIMMED` in
/// `src/state/videoStart.ts`.
const TRIMMED: &str = "Its footage is no longer in the recording: the oldest part was deleted to make room";

impl Exporter for ClipExporter {
    fn export<'a>(&'a self, req: &'a Request<'a>, job: &'a clip_export::Job) -> BoxFuture<'a, AppResult<Clip>> {
        Box::pin(async move {
            let trimmed_s = self.detail.offset_s - self.offset_s;
            let segments = moved_segments(req.segments, -trimmed_s);
            if segments.iter().any(|s| s.end_s <= 0.0) {
                return Err(AppError::NotFound(TRIMMED.into()));
            }
            let req = Request { segments: &segments, ..*req };
            let mut clip = clip_export::export(&self.deps, &self.detail, &req, job).await?;
            clip.result = clip.result.moved(trimmed_s);
            Ok(clip)
        })
    }
}

/// Joins clips into a gag video. The app's is [`ClipJoiner`]; tests pass a stub.
pub trait Joiner: Send + Sync {
    /// Writes the whole of `clips`, in order, joined with crossfades, to `out` as
    /// [`clip_export::join_clips`] does: progress and cancelling through `job`, no output file
    /// (and the one it replaces untouched) when it fails.
    fn join<'a>(
        &'a self,
        clips: &'a [PathBuf],
        title: &'a str,
        out: &'a Path,
        job: &'a clip_export::Job,
    ) -> BoxFuture<'a, AppResult<Exported>>;
}

/// The clip export module with this machine's ffmpeg.
pub struct ClipJoiner {
    pub deps: clip_export::Deps,
}

impl Joiner for ClipJoiner {
    fn join<'a>(
        &'a self,
        clips: &'a [PathBuf],
        title: &'a str,
        out: &'a Path,
        job: &'a clip_export::Job,
    ) -> BoxFuture<'a, AppResult<Exported>> {
        Box::pin(clip_export::join_clips(&self.deps, clips, title, out, job))
    }
}

/// Exporters for the tests: one that writes the clip, one that fails, one that runs until it is cancelled.
#[cfg(test)]
pub(crate) mod stub {
    use super::*;
    use crate::media::clip_export::Target;
    use steamreplay_core::app::You;
    use steamreplay_core::ledger::LoggedSound;

    pub enum Stub {
        /// Writes `bytes` as the clip, reporting half way and done.
        Writes(&'static [u8]),
        /// Writes a clip with the Mix alone, as from a Recording with a broken Track.
        WritesMixAlone,
        Fails,
        /// Reports that it started, then runs until it is cancelled.
        Hangs,
    }

    pub fn exporter(stub: Stub) -> Arc<dyn Exporter> {
        Arc::new(stub)
    }

    impl Exporter for Stub {
        fn export<'a>(&'a self, req: &'a Request<'a>, job: &'a clip_export::Job) -> BoxFuture<'a, AppResult<Clip>> {
            Box::pin(async move {
                let path = match req.target {
                    Target::File { path, .. } => path.to_owned(),
                    Target::Folder { dir, name } => dir.join(format!("{}.mp4", name.unwrap_or("clip"))),
                };
                (job.progress)(0.5);
                match self {
                    Stub::Writes(_) | Stub::WritesMixAlone => {
                        let bytes = if let Stub::Writes(bytes) = self { bytes } else { &b"clip"[..] };
                        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                        std::fs::write(&path, bytes).unwrap();
                    }
                    Stub::Fails => return Err(AppError::Ffmpeg("no encoder".into())),
                    Stub::Hangs => {
                        job.cancel.cancelled().await;
                        return Err(AppError::Cancelled);
                    }
                }
                (job.progress)(1.0);
                let (in_s, out_s) = (req.segments[0].start_s, req.segments[req.segments.len() - 1].end_s);
                let result = ExportResult {
                    path,
                    actual_in_s: in_s,
                    actual_out_s: out_s,
                    segments: req.segments.to_vec(),
                    size_bytes: 10,
                    encoder: "stub".into(),
                    fell_back: false,
                };
                let name = match req.target {
                    Target::Folder { name, .. } => name.map(str::to_owned),
                    Target::File { .. } => None,
                };
                let sound =
                    if matches!(self, Stub::WritesMixAlone) { LoggedSound::TracksUnreadable } else { LoggedSound::Mix };
                Ok(Clip { result, name, sound })
            })
        }
    }

    /// The "You are" setting in memory.
    pub struct Chosen(std::sync::Mutex<Option<You>>);

    impl you::Choice for Chosen {
        fn stored(&self) -> Option<You> {
            self.0.lock().unwrap().clone()
        }

        fn keep(&self, you: Option<You>) -> AppResult<()> {
            *self.0.lock().unwrap() = you;
            Ok(())
        }
    }

    pub fn chosen(you: You) -> Arc<Chosen> {
        chosen_or_nobody(Some(you))
    }

    pub fn chosen_or_nobody(you: Option<You>) -> Arc<Chosen> {
        Arc::new(Chosen(std::sync::Mutex::new(you)))
    }

    /// Upload options with the Persons Ana (3) and Ben (4), and no games or tags.
    pub const PERSONS: &str = r#"{"games":[],"tags":[],"folder_rules":{"video":[],"image":[]},
        "persons":[{"id":3,"name":"Ana"},{"id":4,"name":"Ben"}]}"#;

    /// A context on `data_dir` whose events land in the returned list.
    pub fn ctx(data_dir: &std::path::Path, fireshare: Option<Client>) -> (Ctx, Arc<std::sync::Mutex<Vec<JobEvent>>>) {
        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = events.clone();
        let ctx = Ctx {
            data_dir: data_dir.to_owned(),
            work_dir: data_dir.join("job"),
            fireshare,
            you: Arc::new(Chosen(Default::default())),
            ffmpeg: None,
            find_start: Arc::new(|_| None),
            cancel: CancellationToken::new(),
            report: Arc::new(move |e| seen.lock().unwrap().push(e)),
        };
        (ctx, events)
    }
}
