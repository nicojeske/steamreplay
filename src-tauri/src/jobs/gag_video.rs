//! Gag video: "Make video" joins the clips of a running gag's kept members into one video
//! (ADR 0005) and stores it on the gag; "Upload" then sends it to Fireshare, titled like the gag and
//! tagged with everyone on its kept members, and stores the link on the gag. Both are one job, as
//! a Highlight publish is: the steps run in order and a failed step leaves the ones before it done.

use std::sync::Arc;

use super::publish::{GameChoice, upload_meta_of};
use super::{Ctx, JobEvent, JobPhase, Joiner, blocking, not_connected};
use crate::fireshare::{ClipFacts, UploadMeta};
use crate::media::clip_export;
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::gag_video::{self, Plan};
use steamreplay_core::highlights;

/// The make step: the joiner to join the clips with.
pub struct Make {
    pub joiner: Arc<dyn Joiner>,
}

/// One gag video job.
pub struct GagVideo {
    pub recording: String,
    pub gag: String,
    /// Make the video first; `None` starts at the upload step.
    pub make: Option<Make>,
    /// Upload the video once it is made, if Fireshare is connected; `None`: no upload.
    pub upload: Option<GameChoice>,
}

/// Runs the steps of `job` and returns the end event (also the cancelled or failed one).
pub async fn run(ctx: &Ctx, job: GagVideo) -> JobEvent {
    let GagVideo { recording, gag, make, upload } = job;
    let made = make.is_some();
    if let Some(make) = make
        && let Err(e) = make_video(ctx, &recording, &gag, &make).await
    {
        return JobEvent::stopped(JobPhase::Export, e, None);
    }
    let Some(game) = upload else { return JobEvent::Done { record: None, export: None, upload: None } };
    let Some(client) = &ctx.fireshare else {
        // A make without Fireshare connected makes the video and uploads nothing; an upload from the
        // header has nowhere to go.
        return if made {
            JobEvent::Done { record: None, export: None, upload: None }
        } else {
            JobEvent::stopped(JobPhase::Upload, not_connected(), None)
        };
    };
    match send(ctx, client, &recording, &gag, game).await {
        Ok(upload) => JobEvent::Done { record: None, export: None, upload: Some(upload) },
        Err(e) => JobEvent::stopped(JobPhase::Upload, e, None),
    }
}

/// Joins the clips of the gag's kept members as they are now into its video file and stores it on
/// the gag. A failed or cancelled join changes nothing, the earlier video included.
async fn make_video(ctx: &Ctx, recording: &str, gag: &str, make: &Make) -> AppResult<()> {
    (ctx.report)(JobEvent::running(JobPhase::Export, 0.0));
    let plan = blocking({
        let (data_dir, recording, gag) = (ctx.data_dir.clone(), recording.to_owned(), gag.to_owned());
        move || gag_video::plan(&data_dir, &recording, &gag)
    })
    .await?;
    let Plan { title, members, clips, start_s, out } = plan;
    let started = std::time::Instant::now();
    let joined = make.joiner.join(&clips, &title, &out, &ctx.export_job()).await;
    let done = joined.map_err(|e| clip_export::plain_error(e, out.parent().expect("a clip path has a folder")))?;
    log::info!(
        "made the video of running gag {gag} of {recording} from {} clips with {}{} in {:?}",
        clips.len(),
        done.encoder,
        if done.fell_back { " (software fallback)" } else { "" },
        started.elapsed()
    );
    blocking({
        let (data_dir, recording, gag) = (ctx.data_dir.clone(), recording.to_owned(), gag.to_owned());
        move || highlights::record_gag_video(&data_dir, &recording, &gag, &out, &members, start_s).map(|_| ())
    })
    .await
}

/// Uploads the gag's video with its title and the people of its kept members as they are now, and
/// stores the link on the gag.
async fn send(
    ctx: &Ctx,
    client: &crate::fireshare::Client,
    recording: &str,
    gag: &str,
    game: GameChoice,
) -> AppResult<crate::fireshare::UploadResult> {
    if ctx.cancel.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    let details = blocking({
        let (data_dir, recording, gag) = (ctx.data_dir.clone(), recording.to_owned(), gag.to_owned());
        move || gag_video::upload_details(&data_dir, &recording, &gag)
    })
    .await?;
    (ctx.report)(JobEvent::running(JobPhase::Upload, 0.0));
    let options = ctx.upload_options(client).await?;
    let recorded_at = ctx.recorded_at(recording, details.start_s).await;
    let recorder_id = ctx.recorder_id(client, &details.video, Some(&options)).await?;
    let facts = ClipFacts { recorder_id, recorded_at, reason: Some(details.reason), ..Default::default() };
    let meta = UploadMeta { facts, ..upload_meta_of(&options, &details.title, &details.people, game) };
    let started = std::time::Instant::now();
    let upload = client.upload(&details.video, &meta, &ctx.progress(JobPhase::Upload), &ctx.cancel).await?;
    log::info!(
        "{} the video of running gag {gag} of {recording} at {} in {:?}",
        if upload.duplicate { "found" } else { "uploaded" },
        upload.url,
        started.elapsed()
    );
    // Stored whatever became of the gag meanwhile: the video is on Fireshare either way.
    let stored = blocking({
        let (data_dir, recording, gag, url) =
            (ctx.data_dir.clone(), recording.to_owned(), gag.to_owned(), upload.url.clone());
        move || highlights::record_gag_upload(&data_dir, &recording, &gag, &url).map(|_| ())
    })
    .await;
    match stored {
        Ok(()) => {}
        Err(AppError::NotFound(e)) => log::warn!("not storing the Fireshare link {}: {e}", upload.url),
        Err(e) => return Err(e),
    }
    Ok(upload)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use futures_util::future::BoxFuture;

    use super::super::stub;
    use super::*;
    use crate::fireshare::test_server::{chunks_field, field, mock, test_client};
    use crate::media::clip_export::Job;
    use crate::media::clip_export::tests::with_ffmpeg;
    use crate::media::export::{ClipSound, Exported};
    use steamreplay_core::app::You;
    use steamreplay_core::highlights::{GagDraft, Segment, Status, Suggestion, TitledSegments};
    use steamreplay_testkit::clip_file::{self, TRACK_STREAMS};

    const RECORDING: &str = "1/bg/bg_1_20261015_210120";

    /// A recording with records h1 to h3 (100, 300 and 500 s) in the running gag g1, all kept, with
    /// clip files, h1 and h3 tagged anna, h2 tagged anna and ben.
    fn with_kept_gag() -> tempfile::TempDir {
        let data = tempfile::tempdir().unwrap();
        let at = "2026-10-15T22:00:00+00:00";
        let batch: Vec<Suggestion> = (0..3)
            .map(|n| Suggestion {
                segments: vec![Segment { start_s: 100.0 + 200.0 * f64::from(n), end_s: 120.0 + 200.0 * f64::from(n) }],
                kind: highlights::Kind::Funny,
                title: format!("Ace {n}"),
                reason: "laughter".into(),
                quote: None,
                rank: 3,
            })
            .collect();
        highlights::add_suggestions(data.path(), RECORDING, 0.0, "test", at, &batch, false).unwrap();
        let gag = GagDraft {
            title: "Nico vs. Claw".into(),
            reason: "again".into(),
            // Not in time order.
            members: ["h2", "h3", "h1"].map(str::to_owned).to_vec(),
        };
        highlights::add_suggestions_and_gags(data.path(), RECORDING, 0.0, "test", at, &[], &[gag], true).unwrap();
        for (id, people) in [("h1", &["anna"][..]), ("h2", &["anna", "ben"]), ("h3", &["anna"])] {
            let n: f64 = id[1..].parse().unwrap();
            let saved = TitledSegments {
                segments: vec![Segment { start_s: 200.0 * n - 100.0, end_s: 200.0 * n - 80.0 }],
                title: format!("Ace {id}"),
            };
            let people: Vec<String> = people.iter().map(|p| (*p).to_owned()).collect();
            highlights::approve(data.path(), RECORDING, 0.0, id, Status::Suggested, &saved, &people, |clip| {
                std::fs::write(clip.out, id).map_err(|e| AppError::io(clip.out.display(), e))
            })
            .unwrap();
        }
        data
    }

    enum Join {
        Writes,
        Fails,
        Hangs,
    }

    /// A joiner that records what it was asked to join, then writes `video`.
    struct Joins {
        how: Join,
        seen: Mutex<Vec<(Vec<PathBuf>, String, PathBuf)>>,
    }

    fn joiner(how: Join) -> Arc<Joins> {
        Arc::new(Joins { how, seen: Mutex::new(Vec::new()) })
    }

    impl Joiner for Joins {
        fn join<'a>(
            &'a self,
            clips: &'a [PathBuf],
            title: &'a str,
            out: &'a Path,
            job: &'a Job,
        ) -> BoxFuture<'a, AppResult<Exported>> {
            Box::pin(async move {
                self.seen.lock().unwrap().push((clips.to_vec(), title.to_owned(), out.to_owned()));
                (job.progress)(0.5);
                match self.how {
                    Join::Writes => std::fs::write(out, b"video").unwrap(),
                    Join::Fails => return Err(AppError::Ffmpeg("no encoder".into())),
                    Join::Hangs => {
                        job.cancel.cancelled().await;
                        return Err(AppError::Cancelled);
                    }
                }
                (job.progress)(1.0);
                Ok(Exported { size_bytes: 5, encoder: "stub".into(), fell_back: false, sound: ClipSound::Mix })
            })
        }
    }

    fn make(joiner: &Arc<Joins>, upload: Option<GameChoice>) -> GagVideo {
        GagVideo { recording: RECORDING.into(), gag: "g1".into(), make: Some(Make { joiner: joiner.clone() }), upload }
    }

    fn the_gag(data: &Path) -> highlights::Gag {
        highlights::list(data, RECORDING, 0.0).unwrap().gags.remove(0)
    }

    fn clip(data: &Path, id: &str) -> PathBuf {
        highlights::clip_path(data, RECORDING, id)
    }

    #[tokio::test]
    async fn making_the_video_joins_the_kept_clips_in_time_order_and_stores_the_file_on_the_gag() {
        let data = with_kept_gag();
        let (ctx, events) = stub::ctx(data.path(), None);
        let joins = joiner(Join::Writes);
        let end = run(&ctx, make(&joins, None)).await;
        assert!(matches!(end, JobEvent::Done { upload: None, .. }), "{end:?}");
        let out = clip(data.path(), "g1");
        assert_eq!(
            *joins.seen.lock().unwrap(),
            [(["h1", "h2", "h3"].map(|id| clip(data.path(), id)).to_vec(), "Nico vs. Claw".to_owned(), out.clone())]
        );
        let gag = the_gag(data.path());
        assert_eq!(gag.video.as_deref(), Some(out.file_name().unwrap().to_str().unwrap()));
        assert_eq!(gag.video_members, ["h1", "h2", "h3"]);
        assert_eq!(std::fs::read(out).unwrap(), b"video");
        assert!(highlights::list(data.path(), RECORDING, 0.0).unwrap().stale_gag_videos.is_empty());
        let events = events.lock().unwrap();
        assert!(matches!(events.first(), Some(JobEvent::Running { phase: JobPhase::Export, .. })), "{events:?}");
        assert!(!events.iter().any(|e| matches!(e, JobEvent::Running { phase: JobPhase::Upload, .. })), "{events:?}");
    }

    #[tokio::test]
    async fn a_missing_clip_fails_the_job_naming_it_and_joins_nothing() {
        let data = with_kept_gag();
        std::fs::remove_file(clip(data.path(), "h2")).unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let joins = joiner(Join::Writes);
        let end = run(&ctx, make(&joins, None)).await;
        let JobEvent::Failed { phase: JobPhase::Export, error: AppError::NotFound(message), .. } = end else {
            panic!("{end:?}")
        };
        assert!(message.contains("Ace h2"), "{message}");
        assert!(joins.seen.lock().unwrap().is_empty());
        assert_eq!(the_gag(data.path()).video, None);
        assert!(!clip(data.path(), "g1").exists());
    }

    #[tokio::test]
    async fn a_gag_with_one_kept_member_fails_the_job() {
        let data = with_kept_gag();
        highlights::unapprove(data.path(), RECORDING, 0.0, "h1").unwrap();
        highlights::unapprove(data.path(), RECORDING, 0.0, "h3").unwrap();
        let (ctx, _) = stub::ctx(data.path(), None);
        let joins = joiner(Join::Writes);
        let end = run(&ctx, make(&joins, None)).await;
        assert!(
            matches!(end, JobEvent::Failed { phase: JobPhase::Export, error: AppError::Conflict(_), .. }),
            "{end:?}"
        );
        assert!(joins.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_failed_join_leaves_the_gag_as_it_was() {
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, make(&joiner(Join::Fails), None)).await;
        let JobEvent::Failed { phase: JobPhase::Export, error: AppError::Ffmpeg(message), .. } = &end else {
            panic!("{end:?}")
        };
        assert!(message.text.starts_with("ffmpeg couldn't write the clip."), "{message}");
        assert_eq!(the_gag(data.path()).video, None);
    }

    #[tokio::test]
    async fn a_cancelled_join_ends_cancelled() {
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        ctx.cancel.cancel();
        let end = run(&ctx, make(&joiner(Join::Hangs), None)).await;
        assert!(matches!(end, JobEvent::Cancelled), "{end:?}");
        assert_eq!(the_gag(data.path()).video, None);
    }

    /// The server's games and tags: game 2 "Deadlock" with folder "Deadlock", tags anna (1) and ben (2).
    const OPTIONS: &str = r#"{"default_folder":"uploads","games":[{"id":2,"name":"Deadlock"}],
        "tags":[{"id":1,"name":"anna","color":null},{"id":2,"name":"ben","color":null}],
        "folder_rules":{"video":[{"folder":"Deadlock","game_id":2}],"image":[]}}"#;
    /// A whole upload of the 5-byte video in one chunk.
    const UPLOAD: [(u16, &str); 3] =
        [(200, r#"{"exists":false}"#), (202, r#"{"received":1,"total":1}"#), (201, r#"{"status":"accepted"}"#)];

    #[tokio::test]
    async fn uploading_sends_the_video_titled_like_the_gag_for_everyone_on_its_members_and_stores_the_link() {
        let data = with_kept_gag();
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let joins = joiner(Join::Writes);
        let game = GameChoice { picked: Some(2), remembered: None };
        let end = run(&ctx, make(&joins, Some(game))).await;
        let JobEvent::Done { upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert!(upload.url.starts_with(&format!("{base}/w/")), "{}", upload.url);
        assert_eq!(the_gag(data.path()).fireshare_url.as_ref(), Some(&upload.url));
        let chunk = &seen.lock().unwrap()[2];
        assert_eq!(field(chunk, "title").as_deref(), Some("Nico vs. Claw"));
        assert_eq!(field(chunk, "game_id").as_deref(), Some("2"));
        assert_eq!(field(chunk, "folder").as_deref(), Some("Deadlock"));
        // anna is on all three members and ben on one: each is tagged once.
        assert_eq!(field(chunk, "tag_ids").as_deref(), Some("1,2"));
        let phases: Vec<JobPhase> = events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| if let JobEvent::Running { phase, .. } = e { Some(*phase) } else { None })
            .collect();
        let first_upload = phases.iter().position(|p| *p == JobPhase::Upload).expect("an upload phase");
        assert!(phases[..first_upload].iter().all(|p| *p == JobPhase::Export), "{phases:?}");
    }

    #[tokio::test]
    async fn a_gag_video_with_tracks_is_uploaded_naming_the_you_are_person() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        run(&ctx, make(&joiner(Join::Writes), None)).await;
        clip_file::with_streams(&paths.ffmpeg, &clip(data.path(), "g1"), 1.0, &TRACK_STREAMS);
        let (base, seen) =
            mock(vec![(200, stub::PERSONS), (200, r#"{"exists":false}"#), (201, r#"{"status":"accepted"}"#)]).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base).with_chunks_of(1 << 20)));
        ctx.ffmpeg = Some(paths);
        ctx.you = stub::chosen(You { person_id: 4, name: "Ben".into(), server: base });
        let job = GagVideo { make: None, ..make(&joiner(Join::Fails), Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        assert_eq!(chunks_field(&seen.lock().unwrap(), "recorder_id").as_deref(), Some("4"));
    }

    #[tokio::test]
    async fn uploading_says_when_the_first_member_of_the_video_was_recorded_and_the_gags_reason() {
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        run(&ctx, make(&joiner(Join::Writes), None)).await;
        // The video still starts with h1, which left the gag.
        highlights::unapprove(data.path(), RECORDING, 0.0, "h1").unwrap();
        highlights::remove_gag_member(data.path(), RECORDING, "g1", "h1").unwrap();
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let job = GagVideo { make: None, ..make(&joiner(Join::Fails), Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        let seen = seen.lock().unwrap();
        // 21:01:20 and 100 s.
        assert_eq!(chunks_field(&seen, "recordedAt").as_deref(), Some("2026-10-15T21:03:00.000+00:00"));
        assert_eq!(chunks_field(&seen, "reason").as_deref(), Some("again"));
        assert_eq!((chunks_field(&seen, "kind"), chunks_field(&seen, "quote")), (None, None));
    }

    #[tokio::test]
    async fn a_gag_that_a_person_started_is_uploaded_without_a_reason() {
        let data = with_kept_gag();
        highlights::delete_gag(data.path(), RECORDING, "g1").unwrap();
        let gag = highlights::start_gag(data.path(), RECORDING, "h2", "2026-10-15T23:00:00+00:00").unwrap().id;
        highlights::add_gag_member(data.path(), RECORDING, &gag, "h3").unwrap();
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let job = GagVideo { gag, ..make(&joiner(Join::Writes), Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        let seen = seen.lock().unwrap();
        assert_eq!(chunks_field(&seen, "recordedAt").as_deref(), Some("2026-10-15T21:06:20.000+00:00"));
        assert_eq!(chunks_field(&seen, "reason"), None);
    }

    #[tokio::test]
    async fn uploading_from_the_header_sends_the_video_that_is_there_without_making_it_again() {
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        let joins = joiner(Join::Writes);
        run(&ctx, make(&joins, None)).await;
        let (base, _) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let job = GagVideo { make: None, ..make(&joins, Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        assert_eq!(joins.seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn uploading_a_gag_without_a_video_fails_and_so_does_uploading_without_fireshare() {
        let data = with_kept_gag();
        let (base, seen) = mock(vec![]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let job = GagVideo { make: None, ..make(&joiner(Join::Writes), Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(
            matches!(end, JobEvent::Failed { phase: JobPhase::Upload, error: AppError::Conflict(_), .. }),
            "{end:?}"
        );
        assert!(seen.lock().unwrap().is_empty());

        let (ctx, _) = stub::ctx(data.path(), None);
        let job = GagVideo { make: None, ..make(&joiner(Join::Writes), Some(GameChoice::default())) };
        let end = run(&ctx, job).await;
        assert!(
            matches!(end, JobEvent::Failed { phase: JobPhase::Upload, error: AppError::Fireshare(_), .. }),
            "{end:?}"
        );
    }

    #[tokio::test]
    async fn making_with_fireshare_unconnected_makes_the_video_and_uploads_nothing() {
        let data = with_kept_gag();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = run(&ctx, make(&joiner(Join::Writes), Some(GameChoice::default()))).await;
        assert!(matches!(end, JobEvent::Done { upload: None, .. }), "{end:?}");
        assert!(the_gag(data.path()).video.is_some());
    }
}
