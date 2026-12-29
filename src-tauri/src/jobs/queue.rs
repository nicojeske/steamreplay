//! Export-queue jobs: export only, upload only, or export then upload, each as one job. An exported
//! Clip is recorded in the Clip ledger, and so is its share link.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{Ctx, Exporter, JobEvent, JobPhase, blocking, not_connected};
use crate::fireshare::{UploadMeta, UploadResult};
use crate::media::clip_export::{self, Request, Target};
use crate::media::export::{EncodeOpts, ExportModeKind, ExportPreset, ExportResult};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::Segment;
use steamreplay_core::ledger::{self, ClipStart, ExportedClip, LoggedSound};

/// The export step: the selection of a Recording, written into `dir`.
pub struct QueueExport {
    pub exporter: Arc<dyn Exporter>,
    pub recording: String,
    /// The offset of the video time that `segments` and the job's result are in.
    pub offset_s: f64,
    /// The Recording's Steam game, for the Clip ledger.
    pub game_name: String,
    /// What to export, at least one; two or more are joined into the clip.
    pub segments: Vec<Segment>,
    /// The clip name; `None` or blank: the default file name.
    pub name: Option<String>,
    pub dir: PathBuf,
    pub opts: EncodeOpts,
    /// The preset `opts` come from, for the Clip ledger.
    pub preset: ExportPreset,
}

/// One job of the export queue.
pub struct QueueJob {
    /// Export first; `None` for an upload-only job.
    pub export: Option<QueueExport>,
    /// The file an upload-only job uploads.
    pub path: Option<PathBuf>,
    /// The Recording an upload-only job's file was exported from, when known.
    pub recording: Option<String>,
    /// Upload the clip with these details; `None`: no upload.
    pub upload: Option<UploadMeta>,
}

/// Runs `job` to its end and returns the end event (also the cancelled or failed one).
pub async fn run(ctx: &Ctx, job: QueueJob) -> JobEvent {
    let QueueJob { export, mut path, mut recording, upload } = job;
    let (mut exported, mut start) = (None, None);
    if let Some(spec) = export {
        recording = Some(spec.recording.clone());
        let offset_s = spec.offset_s;
        match export_clip(ctx, spec).await {
            Ok(result) => {
                path = Some(result.path.clone());
                start =
                    recording.clone().map(|recording| ClipStart { recording, start_s: result.actual_in_s + offset_s });
                if upload.is_some() {
                    let exported = Some(result.path.clone());
                    (ctx.report)(JobEvent::Running { phase: JobPhase::Upload, fraction: 0.0, exported });
                }
                exported = Some(result);
            }
            Err(e) => return JobEvent::stopped(JobPhase::Export, e, None),
        }
    }
    let Some(meta) = upload else { return JobEvent::Done { record: None, export: exported, upload: None } };
    let Some(path) = path else {
        return JobEvent::stopped(JobPhase::Upload, AppError::NotFound("nothing to upload".into()), None);
    };
    if start.is_none() {
        let (data_dir, path, recording) = (ctx.data_dir.clone(), path.clone(), recording.clone());
        start = blocking(move || Ok(ledger::start_of(&data_dir, &path, recording.as_deref()))).await.unwrap_or(None);
    }
    match upload_clip(ctx, &path, recording, start, meta).await {
        Ok(upload) => JobEvent::Done { record: None, export: exported, upload: Some(upload) },
        Err(e) => JobEvent::stopped(JobPhase::Upload, e, Some(path)),
    }
}

/// Uploads the file, unless the server already has it, and attaches the share link to its Clip in
/// the Clip ledger: in the log of `recording` when it is known, else wherever the ledger finds it.
async fn upload_clip(
    ctx: &Ctx,
    path: &Path,
    recording: Option<String>,
    start: Option<ClipStart>,
    mut meta: UploadMeta,
) -> AppResult<UploadResult> {
    let Some(client) = &ctx.fireshare else {
        return Err(not_connected());
    };
    (ctx.report)(JobEvent::running(JobPhase::Upload, 0.0));
    // Nobody said why this one was picked, so there is nothing to add to what the app knows.
    let start = start.as_ref().map(|start| (start.recording.as_str(), start.start_s));
    meta.facts = ctx.clip_facts(client, path, start, None).await?;
    let started = std::time::Instant::now();
    let upload = client.upload(path, &meta, &ctx.progress(JobPhase::Upload), &ctx.cancel).await?;
    log::info!(
        "{} {} at {} in {:?}",
        if upload.duplicate { "found" } else { "uploaded" },
        path.display(),
        upload.url,
        started.elapsed()
    );
    let (data_dir, path, url, title) = (ctx.data_dir.clone(), path.to_owned(), upload.url.clone(), meta.title);
    update_ledger("could not store the share link in the Clip ledger", move || {
        ledger::attach_link(&data_dir, &path, recording.as_deref(), &url, title.as_deref())
    })
    .await;
    Ok(upload)
}

/// Exports the selection and records the Clip in the Clip ledger (a failure there is only logged:
/// the file is written).
async fn export_clip(ctx: &Ctx, spec: QueueExport) -> AppResult<ExportResult> {
    (ctx.report)(JobEvent::running(JobPhase::Export, 0.0));
    let QueueExport { exporter, recording, offset_s, game_name, segments, name, dir, opts, preset } = spec;
    let target = Target::Folder { dir: &dir, name: name.as_deref() };
    let req = Request { segments: &segments, opts, target };
    let clip = exporter.export(&req, &ctx.export_job()).await.map_err(|e| clip_export::plain_error(e, &dir))?;
    let ExportResult { path, actual_in_s, actual_out_s, segments, size_bytes, .. } = &clip.result;
    let logged = ExportedClip {
        path: path.clone(),
        name: clip.name.clone(),
        game_name,
        in_s: *actual_in_s,
        out_s: *actual_out_s,
        segments: segments.clone(),
        mode: ExportModeKind::Precise,
        preset: Some(preset),
        opts: Some(opts),
        sound: clip.sound,
        size_bytes: *size_bytes,
        finished_at: chrono::Local::now().to_rfc3339(),
        fireshare_url: None,
        upload_title: None,
        removed_from_recent: false,
    };
    let data_dir = ctx.data_dir.clone();
    update_ledger("could not record the exported clip", move || {
        ledger::record(&data_dir, &recording, offset_s, &logged)
    })
    .await;
    if clip.sound == LoggedSound::TracksUnreadable {
        (ctx.report)(JobEvent::TracksUnreadable);
    }
    Ok(clip.result)
}

/// Runs a Clip ledger write off the async runtime; a failure is only logged as `what`.
async fn update_ledger(what: &'static str, update: impl FnOnce() -> AppResult<()> + Send + 'static) {
    let done = tokio::task::spawn_blocking(update).await.unwrap_or_else(|e| Err(AppError::Io(e.to_string().into())));
    if let Err(e) = done {
        log::warn!("{what}: {}", e.full());
    }
}

#[cfg(test)]
mod tests {
    use super::super::stub::{self, Stub};
    use super::*;
    use crate::fireshare::test_server::{HOLD, chunks_field, in_two_chunks, mock, test_client};
    use crate::jobs::ClipExporter;
    use crate::media::clip_export::tests::with_ffmpeg;
    use steamreplay_core::app::You;
    use steamreplay_core::media::ffmpeg::FfmpegPaths;
    use steamreplay_testkit::clip_file::{self, CLIP_WITH_TRACKS, Stream};

    /// A whole upload of a 10-byte clip in 4-byte chunks.
    const UPLOAD: [(u16, &str); 4] = [
        (200, r#"{"exists":false}"#),
        (202, r#"{"received":1,"total":3}"#),
        (202, r#"{"received":2,"total":3}"#),
        (201, r#"{"status":"accepted"}"#),
    ];

    fn meta() -> Option<UploadMeta> {
        Some(UploadMeta { title: Some("Ace".into()), game_id: Some(2), tag_ids: vec![1], ..Default::default() })
    }

    const RECORDING: &str = "1/bg/bg_1_20261015_210120";

    fn export(stub: Stub, dir: &std::path::Path) -> QueueExport {
        QueueExport {
            exporter: stub::exporter(stub),
            recording: RECORDING.into(),
            offset_s: 0.0,
            game_name: "Deadlock".into(),
            segments: vec![Segment { start_s: 1.0, end_s: 8.0 }],
            name: Some("ace".into()),
            dir: dir.join("out"),
            opts: crate::media::export::ORIGINAL_OPTS,
            preset: ExportPreset::Original,
        }
    }

    fn job(export: Option<QueueExport>, upload: Option<UploadMeta>) -> QueueJob {
        QueueJob { export, path: None, recording: None, upload }
    }

    /// A whole upload of a clip in two chunks.
    const TWO_CHUNKS: [(u16, &str); 3] =
        [(200, r#"{"exists":false}"#), (202, r#"{"received":1,"total":2}"#), (201, r#"{"status":"accepted"}"#)];

    /// Uploads a file with `streams` as Recent exports does, with `you` chosen, to a server that gives `options`
    /// (empty: it is never asked for them); the `recorder_id` that every chunk had.
    async fn recorder_sent(
        paths: &FfmpegPaths,
        streams: &[Stream],
        you: Option<You>,
        options: &[(u16, &'static str)],
    ) -> Option<String> {
        let data = tempfile::tempdir().unwrap();
        let clip = data.path().join("clip.mp4");
        clip_file::with_streams(&paths.ffmpeg, &clip, 1.0, streams);
        let (base, seen) = mock([options, &TWO_CHUNKS].concat()).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(in_two_chunks(&base, &clip)));
        ctx.ffmpeg = Some(paths.clone());
        // "" stands for the server of this upload.
        ctx.you = stub::chosen_or_nobody(you.map(|you| match you.server.as_str() {
            "" => You { server: base.clone(), ..you },
            _ => you,
        }));
        let end = run(&ctx, QueueJob { export: None, path: Some(clip), recording: None, upload: meta() }).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), options.len() + TWO_CHUNKS.len(), "{seen:?}");
        chunks_field(&seen, "recorder_id")
    }

    fn you(person_id: u32, name: &str, server: &str) -> Option<You> {
        Some(You { person_id, name: name.into(), server: server.into() })
    }

    #[tokio::test]
    async fn a_clip_with_tracks_is_uploaded_naming_the_you_are_person_as_the_server_has_them() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let options = [(200, stub::PERSONS)];
        let sent = async |you| recorder_sent(&paths, &CLIP_WITH_TRACKS, you, &options).await;
        // Chosen on this server, and renamed since.
        assert_eq!(sent(you(3, "Anna", "")).await.as_deref(), Some("3"));
        // Deleted and made again.
        assert_eq!(sent(you(9, "Ana", "")).await.as_deref(), Some("3"));
        // Chosen on another server, where another Person has the id.
        assert_eq!(sent(you(4, "Ana", "https://home.example.com")).await.as_deref(), Some("3"));
        // Not listed here: nothing rather than someone else.
        assert_eq!(sent(you(3, "Cara", "https://home.example.com")).await, None);
    }

    #[tokio::test]
    async fn an_upload_names_nobody_with_nobody_chosen_or_for_a_clip_with_one_sound() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        // Neither asks the server for its options.
        assert_eq!(recorder_sent(&paths, &CLIP_WITH_TRACKS, None, &[]).await, None);
        assert_eq!(recorder_sent(&paths, &CLIP_WITH_TRACKS[..1], you(3, "Ana", ""), &[]).await, None);
    }

    #[tokio::test]
    async fn an_export_that_had_to_do_without_tracks_is_uploaded_naming_nobody() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = tempfile::tempdir().unwrap();
        let detail = with_ffmpeg::footage_with_tracks(data.path(), &paths).await;
        std::fs::write(detail.summary.dir.join("chunk-stream4-00002.m4s"), "nothing to play").unwrap();
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        let exporter = Arc::new(ClipExporter { deps, detail, offset_s: 0.0 });
        let spec = QueueExport { exporter, ..export(Stub::Fails, data.path()) };
        // The server isn't asked for its options: there is nobody to look up.
        let (base, seen) = mock(vec![(200, r#"{"exists":false}"#), (201, r#"{"status":"accepted"}"#)]).await;
        let (mut ctx, events) = stub::ctx(data.path(), Some(test_client(&base).with_chunks_of(1 << 30)));
        ctx.ffmpeg = Some(paths);
        ctx.you = stub::chosen_or_nobody(you(3, "Ana", &base));
        let end = run(&ctx, job(Some(spec), meta())).await;
        assert!(matches!(end, JobEvent::Done { export: Some(_), upload: Some(_), .. }), "{end:?}");
        assert!(events.lock().unwrap().iter().any(|e| matches!(e, JobEvent::TracksUnreadable)));
        assert_eq!(chunks_field(&seen.lock().unwrap(), "recorder_id"), None);
    }

    #[tokio::test]
    async fn an_export_whose_options_cant_be_read_keeps_the_file_and_retry_uploads_it() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = tempfile::tempdir().unwrap();
        let detail = with_ffmpeg::footage_with_tracks(data.path(), &paths).await;
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        let exporter = Arc::new(ClipExporter { deps, detail, offset_s: 0.0 });
        let spec = QueueExport { exporter, ..export(Stub::Fails, data.path()) };
        let (base, seen) = mock(vec![(500, "boom")]).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        ctx.ffmpeg = Some(paths.clone());
        ctx.you = stub::chosen_or_nobody(you(3, "Ana", &base));

        let end = run(&ctx, job(Some(spec), meta())).await;

        let JobEvent::Failed { phase: JobPhase::Upload, path: Some(path), .. } = end else { panic!("{end:?}") };
        assert!(path.is_file());
        assert_eq!(seen.lock().unwrap().len(), 1, "nothing was sent after the options");
        assert_eq!(ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0].path, path);

        let (base, seen) = mock([vec![(200, stub::PERSONS)], TWO_CHUNKS.to_vec()].concat()).await;
        ctx.fireshare = Some(in_two_chunks(&base, &path));
        let retry = QueueJob { export: None, path: Some(path), recording: Some(RECORDING.into()), upload: meta() };
        let end = run(&ctx, retry).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        assert_eq!(chunks_field(&seen.lock().unwrap(), "recorder_id").as_deref(), Some("3"));
    }

    #[tokio::test]
    async fn a_file_that_is_gone_is_reported_by_the_upload_itself() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = tempfile::tempdir().unwrap();
        let (base, seen) = mock(vec![]).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        ctx.ffmpeg = Some(paths);
        ctx.you = stub::chosen_or_nobody(you(3, "Ana", &base));
        let gone = Some(data.path().join("gone.mp4"));
        let end = run(&ctx, QueueJob { export: None, path: gone, recording: None, upload: meta() }).await;
        let JobEvent::Failed { error, .. } = end else { panic!("{end:?}") };
        assert!(!matches!(error, AppError::Ffmpeg(_)), "{error:?}");
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_export_only_job_records_the_clip_in_the_ledger() {
        let data = tempfile::tempdir().unwrap();
        let (ctx, events) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(export(Stub::Writes(b"clip"), data.path())), None)).await;
        let JobEvent::Done { record: None, export: Some(result), upload: None } = end else { panic!("{end:?}") };
        assert_eq!(result.path, data.path().join("out").join("ace.mp4"));
        let logged = ledger::clips_of(data.path(), RECORDING, 0.0).unwrap();
        assert_eq!(logged.len(), 1);
        assert_eq!(
            (&logged[0].path, logged[0].name.as_deref(), logged[0].game_name.as_str()),
            (&result.path, Some("ace"), "Deadlock")
        );
        assert_eq!(logged[0].preset, Some(ExportPreset::Original));
        assert_eq!(logged[0].opts, Some(crate::media::export::ORIGINAL_OPTS));
        assert_eq!(logged[0].segments, [Segment { start_s: 1.0, end_s: 8.0 }]);
        assert_eq!(logged[0].fireshare_url, None);
        let events = events.lock().unwrap();
        assert!(events.iter().all(|e| matches!(e, JobEvent::Running { phase: JobPhase::Export, .. })), "{events:?}");
        assert!(matches!(events.last(), Some(JobEvent::Running { fraction, .. }) if *fraction == 1.0), "{events:?}");
    }

    #[tokio::test]
    async fn an_export_with_cuts_joins_its_segments_and_logs_them() {
        let data = tempfile::tempdir().unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let segments = vec![Segment { start_s: 1.0, end_s: 3.0 }, Segment { start_s: 5.0, end_s: 8.0 }];
        let spec = QueueExport { segments: segments.clone(), ..export(Stub::Writes(b"clip"), data.path()) };
        let end = run(&ctx, job(Some(spec), None)).await;
        let JobEvent::Done { export: Some(result), .. } = end else { panic!("{end:?}") };
        assert_eq!(result.segments, segments);
        let logged = &ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0];
        assert_eq!((logged.in_s, logged.out_s, &logged.segments), (1.0, 8.0, &segments));
    }

    #[tokio::test]
    async fn a_job_with_three_segments_writes_a_clip_of_the_joined_length() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = tempfile::tempdir().unwrap();
        let detail = with_ffmpeg::footage(data.path(), &paths).await;
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        let segments = vec![
            Segment { start_s: 1.0, end_s: 4.0 },
            Segment { start_s: 8.25, end_s: 10.5 },
            Segment { start_s: 20.0, end_s: 24.5 },
        ];
        let spec = QueueExport {
            exporter: Arc::new(ClipExporter { deps, detail, offset_s: 0.0 }),
            segments: segments.clone(),
            ..export(Stub::Fails, data.path())
        };
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(spec), None)).await;
        let JobEvent::Done { export: Some(result), .. } = end else { panic!("{end:?}") };
        // 3 + 2.25 + 4.5 s less two crossfades of 0.3 s, within a frame.
        let got = with_ffmpeg::duration(&paths, &result.path).await;
        assert!((got - 9.15).abs() <= 0.05, "{got} s long, want 9.15 s");
        let logged = &ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0];
        assert_eq!((logged.in_s, logged.out_s, &logged.segments), (1.0, 24.5, &segments));
    }

    /// With the init file of a Track missing, the Recording has no separate Tracks to begin with.
    #[tokio::test]
    async fn a_clip_that_had_to_do_without_tracks_is_told_and_logged_as_such() {
        use steamreplay_core::steam::{locate::SteamAccount, recordings::get_session};
        use steamreplay_testkit::nightcap::{self, Spec};

        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        type Damage = fn(&nightcap::Recording);
        let recordings: [(Damage, Option<u32>, bool); 4] = [
            (|_| {}, Some(1), false),
            (|r| std::fs::write(r.chunk(4, 2), "nothing to play").unwrap(), Some(1), true),
            (|r| std::fs::remove_file(r.dir.join("init-stream4.m4s")).unwrap(), Some(1), true),
            // Its Tracks can't be used, but nothing is wrong with them.
            (|_| {}, Some(2), false),
        ];
        for (i, (damage, format, unreadable)) in recordings.into_iter().enumerate() {
            let data = tempfile::tempdir().unwrap();
            let root = data.path().join("nightcap");
            let r = nightcap::make(&paths.ffmpeg, &root, Spec { format, ..Default::default() });
            damage(&r);
            let account = SteamAccount { account_id: "nightcap".into(), recordings_root: root, export_dir: None };
            let id = format!("nightcap/bg/{}", r.folder);
            let detail = get_session(&[account], &Default::default(), &id, |utc| utc).unwrap();
            let exporter = Arc::new(ClipExporter { deps: deps.clone(), detail, offset_s: 0.0 });
            let spec = QueueExport { exporter, ..export(Stub::Fails, data.path()) };
            let (ctx, events) = stub::ctx(data.path(), None);
            let end = run(&ctx, job(Some(spec), None)).await;
            assert!(matches!(end, JobEvent::Done { export: Some(_), .. }), "{i}: {end:?}");
            let told = events.lock().unwrap().iter().filter(|e| matches!(e, JobEvent::TracksUnreadable)).count();
            assert_eq!(told, usize::from(unreadable), "{i}");
            let logged = &ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0];
            let sound = match (i, unreadable) {
                (0, _) => LoggedSound::Tracks,
                (_, true) => LoggedSound::TracksUnreadable,
                _ => LoggedSound::Mix,
            };
            assert_eq!(logged.sound, sound, "{i}");
        }
    }

    #[tokio::test]
    async fn a_logged_clip_says_whether_it_has_tracks() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        for (tracks, sound) in [(false, LoggedSound::Mix), (true, LoggedSound::Tracks)] {
            let data = tempfile::tempdir().unwrap();
            let detail = match tracks {
                false => with_ffmpeg::footage(data.path(), &paths).await,
                true => with_ffmpeg::footage_with_tracks(data.path(), &paths).await,
            };
            let exporter = Arc::new(ClipExporter { deps: deps.clone(), detail, offset_s: 0.0 });
            let spec = QueueExport { exporter, ..export(Stub::Fails, data.path()) };
            let (ctx, _) = stub::ctx(data.path(), None);
            run(&ctx, job(Some(spec), None)).await;
            assert_eq!(ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0].sound, sound);
        }
    }

    /// A Recording was trimmed while the app showed it: what is asked for in the times on screen is cut
    /// from, and logged on, the footage that was seen, by its tone.
    #[tokio::test]
    async fn a_clip_asked_for_before_a_trim_is_of_the_footage_that_was_on_screen() {
        use steamreplay_core::steam::{locate::SteamAccount, recordings::get_session};
        use steamreplay_testkit::nightcap::{self, Sound, Sounds, Spec};

        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("nightcap");
        // Another tone in every chunk: 400 Hz, 600 Hz, 800 Hz and so on.
        let sounds = Sounds {
            game: Sound::Silence,
            mic: Sound::Lavfi("aevalsrc=exprs='0.125*sin(2*PI*(400+200*floor(t/3))*t)':s=48000".into()),
            voice: Sound::Silence,
            other: Sound::Silence,
        };
        let r =
            nightcap::make(&paths.ffmpeg, &root, Spec { first_chunk: 101, chunks: 6, sounds, ..Default::default() });
        let detail = || {
            let account = SteamAccount { account_id: "1".into(), recordings_root: root.clone(), export_dir: None };
            get_session(&[account], &Default::default(), &format!("1/bg/{}", r.folder), |utc| utc).unwrap()
        };
        let shown = detail().offset_s;
        let deps = with_ffmpeg::real_deps(paths.clone()).await;
        let ask = |start_s: f64, end_s: f64| QueueExport {
            exporter: Arc::new(ClipExporter { deps: deps.clone(), detail: detail(), offset_s: shown }),
            offset_s: shown,
            segments: vec![Segment { start_s, end_s }],
            ..export(Stub::Fails, data.path())
        };

        r.trim(2);

        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(ask(9.5, 11.5)), None)).await;
        let JobEvent::Done { export: Some(result), .. } = end else { panic!("{end:?}") };
        assert!((result.actual_in_s - 9.5).abs() < 0.05, "answered in the times on screen: {result:?}");
        let level = |file: &std::path::Path, hz| nightcap::level_db(&nightcap::samples(&paths.ffmpeg, file), hz);
        assert!(level(&result.path, 1000.0) > -30.0, "the fourth chunk's tone");
        assert!(level(&result.path, 1400.0) < -60.0, "not that of the footage at this time now");
        let logged = &ledger::clips_of(data.path(), RECORDING, detail().offset_s).unwrap()[0];
        assert!((logged.in_s - 3.5).abs() < 0.05, "{logged:?}");

        // Half gone: the clip has what is left. All gone: it says so.
        let end = run(&ctx, job(Some(ask(5.0, 8.0)), None)).await;
        let JobEvent::Done { export: Some(result), .. } = end else { panic!("{end:?}") };
        assert!((result.actual_in_s - 6.0).abs() < 0.05, "{result:?}");
        assert!(level(&result.path, 800.0) > -30.0);
        let end = run(&ctx, job(Some(ask(1.0, 3.0)), None)).await;
        let JobEvent::Failed { error, .. } = end else { panic!("{end:?}") };
        assert!(error.to_string().contains("no longer in the recording"), "{error}");
    }

    #[tokio::test]
    async fn an_upload_only_job_attaches_the_link_to_the_logged_clip() {
        let data = tempfile::tempdir().unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(export(Stub::Writes(b"0123456789"), data.path())), None)).await;
        let JobEvent::Done { export: Some(exported), .. } = end else { panic!("{end:?}") };
        let (base, _) = mock(UPLOAD.to_vec()).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let upload_only = QueueJob {
            export: None,
            path: Some(exported.path.clone()),
            recording: Some(RECORDING.into()),
            upload: meta(),
        };
        let end = run(&ctx, upload_only).await;
        let JobEvent::Done { export: None, upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert_eq!(ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0].fireshare_url, Some(upload.url));
        let events = events.lock().unwrap();
        assert!(events.iter().all(|e| matches!(e, JobEvent::Running { phase: JobPhase::Upload, .. })), "{events:?}");
    }

    /// Uploads the file at `path` as Recent exports does, or with its `recording`; what the server got.
    async fn sent(
        data: &Path,
        path: &Path,
        recording: Option<&str>,
        find_start: crate::jobs::FindStart,
    ) -> Vec<String> {
        let (base, seen) = mock(UPLOAD.to_vec()).await;
        let (mut ctx, _) = stub::ctx(data, Some(test_client(&base)));
        ctx.find_start = find_start;
        let (path, recording) = (Some(path.to_owned()), recording.map(str::to_owned));
        let end = run(&ctx, QueueJob { export: None, path, recording, upload: meta() }).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        seen.lock().unwrap().clone()
    }

    /// No Recording is on disk.
    fn gone() -> crate::jobs::FindStart {
        Arc::new(|_| None)
    }

    /// Exports `spec` without an upload; the file.
    async fn exported(data: &Path, spec: QueueExport) -> PathBuf {
        let (ctx, _) = stub::ctx(data, None);
        let end = run(&ctx, job(Some(spec), None)).await;
        let JobEvent::Done { export: Some(result), .. } = end else { panic!("{end:?}") };
        result.path
    }

    #[tokio::test]
    async fn an_export_then_upload_says_when_its_first_segment_was_recorded_and_no_reason() {
        let data = tempfile::tempdir().unwrap();
        let (base, seen) = mock(UPLOAD.to_vec()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let segments = vec![Segment { start_s: 1.5, end_s: 3.0 }, Segment { start_s: 5.0, end_s: 8.0 }];
        // Of a Recording whose first 600 s are gone.
        let spec = QueueExport { segments, offset_s: 600.0, ..export(Stub::Writes(b"0123456-30"), data.path()) };
        let end = run(&ctx, job(Some(spec), meta())).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        let seen = seen.lock().unwrap();
        assert_eq!(chunks_field(&seen, "recordedAt").as_deref(), Some("2026-10-15T21:11:21.500+00:00"));
        for name in ["kind", "reason", "quote"] {
            assert_eq!(chunks_field(&seen, name), None, "{name}");
        }
    }

    /// An account in `root` with a background Recording of five chunks from 00:59:50 UTC on the night the
    /// clocks go back at 01:00 UTC, and a clip that Steam saved.
    fn steam(root: &Path) -> steamreplay_core::steam::locate::SteamAccount {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("core/tests/fixtures");
        let clip = root.join("clips/clip_1478500_20260913_011121/video/bg_1478500_20260912_225341");
        for (dir, chunks) in [(&root.join("video").join("bg_1_20261025_005950"), 5), (&clip, 2)] {
            std::fs::create_dir_all(dir).unwrap();
            for n in 1..=chunks {
                std::fs::write(dir.join(format!("chunk-stream0-{n:05}.m4s")), b"v").unwrap();
            }
        }
        std::fs::copy(fixtures.join("session_clip_1478500.mpd"), clip.join("session.mpd")).unwrap();
        steamreplay_core::steam::locate::SteamAccount {
            account_id: "1".into(),
            recordings_root: root.to_owned(),
            export_dir: None,
        }
    }

    const OVER_THE_CHANGE: &str = "1/bg/bg_1_20261025_005950";
    const SAVED_CLIP: &str = "1/clip/clip_1478500_20260913_011121";

    /// The Recording `id` in the folder of [`steam`] as it is now.
    fn summary(
        account: &steamreplay_core::steam::locate::SteamAccount,
        id: &str,
    ) -> AppResult<steamreplay_core::steam::recordings::SessionSummary> {
        let accounts = std::slice::from_ref(account);
        Ok(steamreplay_core::steam::recordings::get_session(accounts, &Default::default(), id, |utc| utc)?.summary)
    }

    #[tokio::test]
    async fn recent_exports_upload_the_same_time_when_the_recording_is_trimmed_and_when_it_is_gone() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("gamerecordings");
        let account = steam(&root);
        let footage = root.join("video/bg_1_20261025_005950");
        let trim = |chunks: std::ops::RangeInclusive<u32>| {
            chunks.for_each(|n| std::fs::remove_file(footage.join(format!("chunk-stream0-{n:05}.m4s"))).unwrap());
        };
        trim(1..=2);
        let offset_s = summary(&account, OVER_THE_CHANGE).unwrap().offset_s;
        assert_eq!(offset_s, 6.0);
        let spec = |bytes, name: &str| QueueExport {
            recording: OVER_THE_CHANGE.into(),
            offset_s,
            segments: vec![Segment { start_s: 5.0, end_s: 8.0 }],
            name: Some(name.into()),
            ..export(Stub::Writes(bytes), data.path())
        };
        let first = exported(data.path(), spec(b"0123trim-1", "one")).await;
        let second = exported(data.path(), spec(b"0123gone-2", "two")).await;
        // 11 s after the start, past the change: 02:00:01 on a clock in Berlin.
        let want = Some("2026-10-25T01:00:01.000+00:00".to_owned());

        trim(3..=4);
        let seen = sent(data.path(), &first, None, gone()).await;
        assert_eq!(chunks_field(&seen, "recordedAt"), want);
        assert_eq!(chunks_field(&seen, "reason"), None);
        std::fs::remove_dir_all(&root).unwrap();
        let seen = sent(data.path(), &second, Some(OVER_THE_CHANGE), gone()).await;
        assert_eq!(chunks_field(&seen, "recordedAt"), want);
    }

    #[tokio::test]
    async fn a_clip_of_one_saved_in_steam_has_its_time_only_while_that_is_there() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("gamerecordings");
        let account = steam(&root);
        let offset_s = summary(&account, SAVED_CLIP).unwrap().offset_s;
        let spec = |bytes, name: &str| QueueExport {
            recording: SAVED_CLIP.into(),
            offset_s,
            segments: vec![Segment { start_s: 2.0, end_s: 5.0 }],
            name: Some(name.into()),
            ..export(Stub::Writes(bytes), data.path())
        };
        let first = exported(data.path(), spec(b"0123clip-1", "one")).await;
        let second = exported(data.path(), spec(b"0123clip-2", "two")).await;
        let on_disk: crate::jobs::FindStart = Arc::new(move |id| summary(&account, id).ok()?.recording_start());

        let seen = sent(data.path(), &first, None, on_disk.clone()).await;
        // 22:53:41, the 2:17:39.841 the saved clip starts at, and 2 s.
        assert_eq!(chunks_field(&seen, "recordedAt").as_deref(), Some("2026-09-13T01:11:22.841+00:00"));
        std::fs::remove_dir_all(&root).unwrap();
        let seen = sent(data.path(), &second, None, on_disk).await;
        assert_eq!(chunks_field(&seen, "recordedAt"), None);
    }

    #[tokio::test]
    async fn a_file_that_is_not_in_the_ledger_uploads_without_a_time() {
        let data = tempfile::tempdir().unwrap();
        let file = data.path().join("from elsewhere.mp4");
        std::fs::write(&file, b"elsewhere!").unwrap();
        let seen = sent(data.path(), &file, None, gone()).await;
        assert_eq!(chunks_field(&seen, "recordedAt"), None);
        assert_eq!(chunks_field(&seen, "title").as_deref(), Some("Ace"));
    }

    #[tokio::test]
    async fn an_upload_the_server_already_had_stores_the_title_given() {
        let data = tempfile::tempdir().unwrap();
        let (base, _) = mock(vec![(200, r#"{"exists":true,"video_id":"abc","url":"/w/abc"}"#)]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = run(&ctx, job(Some(export(Stub::Writes(b"already there"), data.path())), meta())).await;
        let JobEvent::Done { upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert!(upload.duplicate);
        let logged = &ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0];
        assert_eq!((logged.upload_title.as_deref(), logged.name.as_deref()), (Some("Ace"), Some("ace")));
    }

    #[tokio::test]
    async fn an_export_then_upload_job_logs_the_clip_with_its_link() {
        let data = tempfile::tempdir().unwrap();
        let (base, seen) = mock(UPLOAD.to_vec()).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = run(&ctx, job(Some(export(Stub::Writes(b"abcdefghij"), data.path())), meta())).await;
        let JobEvent::Done { export: Some(exported), upload: Some(upload), .. } = end else { panic!("{end:?}") };
        let logged = ledger::clips_of(data.path(), RECORDING, 0.0).unwrap();
        assert_eq!((&logged[0].path, logged[0].fireshare_url.as_ref()), (&exported.path, Some(&upload.url)));
        assert!(seen.lock().unwrap()[1].contains("name=\"title\"\r\n\r\nAce\r\n"));
        let phases: Vec<JobPhase> = events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                JobEvent::Running { phase, .. } => Some(*phase),
                _ => None,
            })
            .collect();
        assert_eq!(phases.first(), Some(&JobPhase::Export));
        assert_eq!(phases.last(), Some(&JobPhase::Upload));
        // The upload phase starts by naming the file the export wrote.
        let written = events.lock().unwrap().iter().find_map(|e| match e {
            JobEvent::Running { phase: JobPhase::Upload, exported, .. } => Some(exported.clone()),
            _ => None,
        });
        assert_eq!(written, Some(Some(exported.path)));
    }

    #[tokio::test]
    async fn a_failed_export_ends_with_a_plain_message() {
        let data = tempfile::tempdir().unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(export(Stub::Fails, data.path())), meta())).await;
        let JobEvent::Failed { phase: JobPhase::Export, error, path: None } = end else { panic!("{end:?}") };
        assert!(error.to_string().contains("free space") || error.to_string().contains("is not there"), "{error}");
    }

    #[tokio::test]
    async fn a_failed_upload_after_an_export_keeps_the_path_for_retry() {
        let data = tempfile::tempdir().unwrap();
        let (base, _) = mock(vec![(200, r#"{"exists":false}"#), (401, "Invalid API token.")]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = run(&ctx, job(Some(export(Stub::Writes(b"refused"), data.path())), meta())).await;
        let JobEvent::Failed { phase: JobPhase::Upload, error, path: Some(path) } = end else { panic!("{end:?}") };
        assert!(error.to_string().contains("rejected the API token"), "{error}");
        assert_eq!(path, data.path().join("out").join("ace.mp4"));
        assert!(path.is_file());
        assert_eq!(ledger::clips_of(data.path(), RECORDING, 0.0).unwrap()[0].fireshare_url, None);
    }

    #[tokio::test]
    async fn an_upload_without_fireshare_fails_and_keeps_the_path() {
        let data = tempfile::tempdir().unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, job(Some(export(Stub::Writes(b"x"), data.path())), meta())).await;
        assert!(matches!(end, JobEvent::Failed { phase: JobPhase::Upload, path: Some(_), .. }), "{end:?}");
    }

    /// Runs `job` and cancels it once it reports `phase` (an upload once bytes are on their way).
    async fn cancelled_in(
        data: &Path,
        fireshare: Option<crate::fireshare::Client>,
        job: QueueJob,
        phase: JobPhase,
    ) -> JobEvent {
        let (mut ctx, _) = stub::ctx(data, fireshare);
        let cancel = ctx.cancel.clone();
        ctx.report = Arc::new(move |e| {
            if matches!(e, JobEvent::Running { phase: p, fraction, .. } if p == phase && (p == JobPhase::Export || fraction > 0.0))
            {
                cancel.cancel();
            }
        });
        run(&ctx, job).await
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelling_the_export_leaves_no_clip_and_uploads_nothing() {
        let data = tempfile::tempdir().unwrap();
        let (base, seen) = mock(vec![]).await;
        let job = job(Some(export(Stub::Hangs, data.path())), meta());
        let end = cancelled_in(data.path(), Some(test_client(&base)), job, JobPhase::Export).await;
        assert!(matches!(end, JobEvent::Cancelled), "{end:?}");
        assert!(ledger::clips_of(data.path(), RECORDING, 0.0).unwrap().is_empty());
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelling_the_upload_keeps_the_exported_clip_without_a_link() {
        let data = tempfile::tempdir().unwrap();
        let (base, _) = mock(vec![(200, r#"{"exists":false}"#), (HOLD, "")]).await;
        let job = job(Some(export(Stub::Writes(b"held upload"), data.path())), meta());
        let end = cancelled_in(data.path(), Some(test_client(&base)), job, JobPhase::Upload).await;
        assert!(matches!(end, JobEvent::Cancelled), "{end:?}");
        let logged = ledger::clips_of(data.path(), RECORDING, 0.0).unwrap();
        assert_eq!((logged.len(), logged[0].fireshare_url.as_ref()), (1, None));
    }
}
