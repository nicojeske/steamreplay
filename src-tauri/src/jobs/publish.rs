//! Highlight publish: approving a Suggestion (or an ignored record) exports its clip and keeps the
//! record (ADR 0002: no clip, no Highlight), then, if Fireshare is connected and an upload was asked
//! for, uploads the clip and stores the link on the record. Upload and Retry from a row run the same
//! job from the upload step.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{Ctx, Exporter, JobEvent, JobPhase};
use crate::fireshare::{Client, FireshareOptions, UploadMeta, UploadResult};
use crate::media::clip_export::highlight_request;
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{self, HighlightRecord, Status, TitledRange};

/// The approve step: what the person confirmed in the picker.
pub struct Approval {
    pub exporter: Arc<dyn Exporter>,
    /// The status the app read the record with.
    pub expected: Status,
    pub saved: TitledRange,
    /// Fireshare tag names.
    pub people: Vec<String>,
}

/// The upload step's Fireshare game.
#[derive(Debug, Clone, Copy, Default)]
pub struct GameChoice {
    /// The game picked in the approve picker, `0` for "no game"; `None` when the picker didn't ask.
    pub picked: Option<u32>,
    /// The game remembered for the recording's Steam game (`0`: "no game" was picked before).
    pub remembered: Option<u32>,
}

/// One Highlight publish.
pub struct Publish {
    pub recording: String,
    pub id: String,
    /// Approve first; `None` starts at the upload step (Upload or Retry from a row).
    pub approve: Option<Approval>,
    /// Upload once the record is kept, if Fireshare is connected; `None`: no upload.
    pub upload: Option<GameChoice>,
}

/// Runs `job` to its end and returns the end event (also the cancelled or failed one).
pub async fn publish(ctx: &Ctx, job: Publish) -> JobEvent {
    let Publish { recording, id, approve, upload } = job;
    let mut record = None;
    if let Some(approval) = approve {
        match keep(ctx, &recording, &id, approval).await {
            Ok(kept) => record = Some(kept),
            Err(e) => return JobEvent::stopped(JobPhase::Export, e, None),
        }
    }
    let (Some(game), Some(client)) = (upload, &ctx.fireshare) else {
        return JobEvent::Done { record, export: None, upload: None };
    };
    match send(ctx, client, &recording, &id, game).await {
        Ok(Sent { record, upload }) => JobEvent::Done { record, export: None, upload },
        Err(e) => JobEvent::stopped(JobPhase::Upload, e, None),
    }
}

/// How the upload step ended.
struct Sent {
    /// The record as stored now; `None` if it is gone.
    record: Option<HighlightRecord>,
    /// `None`: nothing was uploaded, the record is no longer kept.
    upload: Option<UploadResult>,
}

/// Uploads the clip of the record as it is stored now, with its current title and people, and
/// stores the link on it. A record that is no longer kept is not uploaded.
async fn send(ctx: &Ctx, client: &Client, recording: &str, id: &str, game: GameChoice) -> AppResult<Sent> {
    if ctx.cancel.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    let current = current(&ctx.data_dir, recording, id).await?;
    let clip = match &current {
        Some(HighlightRecord { status: Status::Kept, clip: Some(clip), .. }) => PathBuf::from(clip),
        _ => {
            log::info!("not uploading highlight {id} of {recording}: it is no longer kept");
            return Ok(Sent { record: current, upload: None });
        }
    };
    let current = current.expect("a kept record");
    ctx.report.as_ref()(JobEvent::running(JobPhase::Upload, 0.0));
    let options = ctx.cancellable(client.options()).await?;
    let meta = upload_meta(&options, &current, game);
    let started = std::time::Instant::now();
    let upload = client.upload(&clip, &meta, &ctx.progress(JobPhase::Upload), &ctx.cancel).await?;
    log::info!(
        "{} highlight {id} of {recording} at {} in {:?}",
        if upload.duplicate { "found" } else { "uploaded" },
        upload.url,
        started.elapsed()
    );
    // Stored whatever became of the record meanwhile: the video is on Fireshare either way.
    let record = match blocking({
        let (data_dir, recording, id, url) = (ctx.data_dir.clone(), recording.to_owned(), id.to_owned(), upload.url.clone());
        move || highlights::record_upload(&data_dir, &recording, &id, &url)
    })
    .await
    {
        Ok(r) => Some(r),
        Err(AppError::NotFound(e)) => {
            log::warn!("not storing the Fireshare link {}: {e}", upload.url);
            None
        }
        Err(e) => return Err(e),
    };
    Ok(Sent { record, upload: Some(upload) })
}

/// The record as stored now; `None` if it is gone.
async fn current(data_dir: &Path, recording: &str, id: &str) -> AppResult<Option<HighlightRecord>> {
    let (data_dir, recording, id) = (data_dir.to_owned(), recording.to_owned(), id.to_owned());
    match blocking(move || highlights::list(&data_dir, &recording)).await {
        Ok(listing) => Ok(listing.records.into_iter().find(|r| r.id == id)),
        Err(AppError::NotFound(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The upload details of a Highlight: its title; the picked game, else the one remembered for the
/// Steam game, if the server still has it, with that game's folder rule; the people as the server's
/// current tag ids. A person the server has no tag for any more is skipped.
pub fn upload_meta(options: &FireshareOptions, record: &HighlightRecord, game: GameChoice) -> UploadMeta {
    let game_id = game.picked.or(game.remembered).filter(|g| options.games.iter().any(|known| known.id == *g));
    let folder =
        game_id.and_then(|g| options.folder_rules.iter().find(|r| r.game_id == g)).map(|r| r.folder.clone());
    let tag_ids = record
        .people
        .iter()
        .filter_map(|name| {
            let tag = options.tags.iter().find(|t| t.name == *name);
            if tag.is_none() {
                log::warn!("not tagging {name}: the Fireshare server has no such tag any more");
            }
            tag.map(|t| t.id)
        })
        .collect();
    UploadMeta { title: Some(record.title.clone()), game_id, tag_ids, folder }
}

/// Runs filesystem work off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Io(format!("background task failed: {e}")))?
}

/// Exports the clip and keeps the record (see [`highlights::approve`]); a failed or cancelled export
/// changes nothing.
async fn keep(ctx: &Ctx, recording: &str, id: &str, approval: Approval) -> AppResult<HighlightRecord> {
    ctx.report.as_ref()(JobEvent::running(JobPhase::Export, 0.0));
    let Approval { exporter, expected, saved, people } = approval;
    let (data_dir, recording, id, job) = (ctx.data_dir.clone(), recording.to_owned(), id.to_owned(), ctx.export_job());
    // `approve` calls its exporter on this thread and keeps the record once the clip is written.
    let runtime = tokio::runtime::Handle::current();
    blocking(move || {
        highlights::approve(&data_dir, &recording, &id, expected, &saved, &people, |clip| {
            runtime.block_on(exporter.export(&highlight_request(clip), &job)).map(|_| ())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::stub::{self, Stub};
    use super::*;
    use crate::fireshare::test_server::{mock, test_client};
    use steamreplay_core::highlights::{Kind, Suggestion};

    const RECORDING: &str = "1/bg/bg_1_20261015_210120";
    const CLIP: &[u8] = b"0123456789";

    /// A data folder with one suggestion, `h1`, covering 1 to 8 s of the recording.
    fn with_suggestion() -> tempfile::TempDir {
        let data = tempfile::tempdir().unwrap();
        let batch = [Suggestion {
            start_s: 1.0,
            end_s: 8.0,
            kind: Kind::Funny,
            title: "Ace".into(),
            reason: "laughter".into(),
            quote: None,
            rank: 3,
        }];
        highlights::add_suggestions(data.path(), RECORDING, "test", "2026-10-15T22:00:00+00:00", &batch, true).unwrap();
        data
    }

    fn saved() -> TitledRange {
        TitledRange { start_s: 2.0, end_s: 7.0, title: "Ace!".into() }
    }

    fn approval(stub: Stub, people: &[&str]) -> Approval {
        Approval {
            exporter: stub::exporter(stub),
            expected: Status::Suggested,
            saved: saved(),
            people: people.iter().map(|p| (*p).to_owned()).collect(),
        }
    }

    fn approve(stub: Stub, upload: Option<GameChoice>) -> Publish {
        Publish { recording: RECORDING.into(), id: "h1".into(), approve: Some(approval(stub, &["anna"])), upload }
    }

    fn record(data: &Path) -> HighlightRecord {
        highlights::list(data, RECORDING).unwrap().records.into_iter().find(|r| r.id == "h1").unwrap()
    }

    #[tokio::test]
    async fn approving_without_fireshare_keeps_the_record_with_its_clip_and_uploads_nothing() {
        let data = with_suggestion();
        let (ctx, events) = stub::ctx(data.path(), None);
        let end = publish(&ctx, approve(Stub::Writes(CLIP), Some(GameChoice::default()))).await;
        let JobEvent::Done { record: Some(done), export: None, upload: None } = end else { panic!("{end:?}") };
        assert_eq!(done, record(data.path()));
        assert_eq!((done.status, done.title.as_str(), done.people.as_slice()), (Status::Kept, "Ace!", &["anna".to_owned()][..]));
        assert_eq!(std::fs::read(done.clip.unwrap()).unwrap(), CLIP);
        let events = events.lock().unwrap();
        assert!(matches!(events.first(), Some(JobEvent::Running { phase: JobPhase::Export, .. })), "{events:?}");
        assert!(!events.iter().any(|e| matches!(e, JobEvent::Running { phase: JobPhase::Upload, .. })), "{events:?}");
    }

    /// The server's games, tags and folder rules: game 2 "Deadlock" with folder "Deadlock", tags anna (1) and ben (2).
    const OPTIONS: &str = r#"{"default_folder":"uploads","games":[{"id":2,"name":"Deadlock"}],
        "tags":[{"id":1,"name":"anna","color":null},{"id":2,"name":"ben","color":null}],
        "folder_rules":{"video":[{"folder":"Deadlock","game_id":2}],"image":[]}}"#;
    /// A whole upload of the 10-byte clip in 4-byte chunks.
    const UPLOAD: [(u16, &str); 4] = [
        (200, r#"{"exists":false}"#),
        (202, r#"{"received":1,"total":3}"#),
        (202, r#"{"received":2,"total":3}"#),
        (201, r#"{"status":"accepted"}"#),
    ];

    /// The value of multipart field `name` in a recorded request.
    fn field(req: &str, name: &str) -> Option<String> {
        let at = req.find(&format!("name=\"{name}\""))?;
        let start = at + req[at..].find("\r\n\r\n")? + 4;
        Some(req[start..].split("\r\n").next()?.to_owned())
    }

    fn picked(game: u32) -> Option<GameChoice> {
        Some(GameChoice { picked: Some(game), remembered: None })
    }

    #[tokio::test]
    async fn approving_with_an_upload_stores_the_link_on_the_record() {
        let data = with_suggestion();
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, approve(Stub::Writes(CLIP), picked(2))).await;
        let JobEvent::Done { record: Some(done), upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert!(!upload.duplicate);
        assert!(upload.url.starts_with(&format!("{base}/w/")), "{}", upload.url);
        assert_eq!(done.fireshare_url.as_ref(), Some(&upload.url));
        assert_eq!(record(data.path()), done);
        assert_eq!(done.status, Status::Kept);
        // The saved title, the picked game with its folder rule, the people as tag ids.
        let chunk = &seen.lock().unwrap()[2];
        assert_eq!(field(chunk, "title").as_deref(), Some("Ace!"));
        assert_eq!(field(chunk, "game_id").as_deref(), Some("2"));
        assert_eq!(field(chunk, "folder").as_deref(), Some("Deadlock"));
        assert_eq!(field(chunk, "tag_ids").as_deref(), Some("1"));
        // Saving, then uploading straight after: the phases in order.
        let phases: Vec<JobPhase> = events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                JobEvent::Running { phase, .. } => Some(*phase),
                _ => None,
            })
            .collect();
        let first_upload = phases.iter().position(|p| *p == JobPhase::Upload).expect("an upload phase");
        assert!(phases[..first_upload].iter().all(|p| *p == JobPhase::Export) && phases[first_upload..].iter().all(|p| *p == JobPhase::Upload), "{phases:?}");
    }

    #[tokio::test]
    async fn a_clip_the_server_already_has_gets_its_link_stored() {
        let data = with_suggestion();
        let (base, seen) = mock(vec![(200, OPTIONS), (200, r#"{"exists":true,"url":"/w/abc"}"#)]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, approve(Stub::Writes(b"already there"), picked(2))).await;
        let JobEvent::Done { record: Some(done), upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert!(upload.duplicate);
        assert_eq!(done.fireshare_url, Some(format!("{base}/w/abc")));
        assert_eq!(record(data.path()).fireshare_url, Some(format!("{base}/w/abc")));
        assert_eq!(seen.lock().unwrap().len(), 2, "nothing is sent");
    }

    #[tokio::test]
    async fn a_failed_upload_leaves_the_record_kept_without_a_link() {
        let data = with_suggestion();
        let (base, _) = mock(vec![(200, OPTIONS), (200, r#"{"exists":false}"#), (401, "Invalid API token.")]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, approve(Stub::Writes(b"refused"), picked(2))).await;
        let JobEvent::Failed { phase: JobPhase::Upload, error, path: None } = end else { panic!("{end:?}") };
        assert!(error.to_string().contains("rejected the API token"), "{error}");
        let kept = record(data.path());
        assert_eq!((kept.status, kept.fireshare_url), (Status::Kept, None));
        assert!(PathBuf::from(kept.clip.unwrap()).is_file());
    }

    #[tokio::test]
    async fn a_failed_export_changes_nothing_and_uploads_nothing() {
        let data = with_suggestion();
        let before = std::fs::read(highlights::path(data.path(), RECORDING)).unwrap();
        let (base, seen) = mock(vec![]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, approve(Stub::Fails, picked(2))).await;
        assert!(matches!(end, JobEvent::Failed { phase: JobPhase::Export, .. }), "{end:?}");
        assert_eq!(std::fs::read(highlights::path(data.path(), RECORDING)).unwrap(), before);
        assert!(seen.lock().unwrap().is_empty());
    }

    /// Upload or Retry from a row: the job from the upload step, with the game remembered for the Steam game.
    fn upload_only() -> Publish {
        let game = GameChoice { picked: None, remembered: Some(2) };
        Publish { recording: RECORDING.into(), id: "h1".into(), approve: None, upload: Some(game) }
    }

    #[tokio::test]
    async fn retry_after_un_approve_uploads_nothing() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        highlights::unapprove(data.path(), RECORDING, "h1").unwrap();
        let (base, seen) = mock(vec![]).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, upload_only()).await;
        let JobEvent::Done { record: Some(r), upload: None, .. } = end else { panic!("{end:?}") };
        assert_eq!((r.status, r.fireshare_url), (Status::Ignored, None));
        assert!(seen.lock().unwrap().is_empty());
        assert!(events.lock().unwrap().is_empty(), "{:?}", events.lock().unwrap());
    }

    #[tokio::test]
    async fn upload_from_a_row_uses_the_title_and_people_the_record_has_now() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        // Re-approved meanwhile with another title and people.
        highlights::unapprove(data.path(), RECORDING, "h1").unwrap();
        let again = Approval {
            expected: Status::Ignored,
            saved: TitledRange { title: "Ace again".into(), ..saved() },
            ..approval(Stub::Writes(b"0123456789ab"), &["ben"])
        };
        publish(&ctx, Publish { approve: Some(again), ..approve(Stub::Fails, None) }).await;
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = publish(&ctx, upload_only()).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        let chunk = &seen.lock().unwrap()[2];
        assert_eq!(field(chunk, "title").as_deref(), Some("Ace again"));
        assert_eq!(field(chunk, "tag_ids").as_deref(), Some("2"));
        assert_eq!(field(chunk, "game_id").as_deref(), Some("2"));
        assert!(record(data.path()).fireshare_url.is_some());
    }

    #[tokio::test]
    async fn un_approving_while_uploading_leaves_the_record_ignored_with_the_link_stored() {
        let data = with_suggestion();
        let (base, _) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        // The person un-approves once the first bytes are on their way.
        let dir = data.path().to_owned();
        let once = std::sync::Once::new();
        ctx.report = Arc::new(move |e| {
            if matches!(e, JobEvent::Running { phase: JobPhase::Upload, fraction } if fraction > 0.0) {
                once.call_once(|| {
                    highlights::unapprove(&dir, RECORDING, "h1").unwrap();
                });
            }
        });
        let end = publish(&ctx, approve(Stub::Writes(CLIP), picked(2))).await;
        let JobEvent::Done { record: Some(done), upload: Some(upload), .. } = end else { panic!("{end:?}") };
        assert_eq!(done.status, Status::Ignored);
        assert_eq!(record(data.path()).fireshare_url, Some(upload.url));
    }

    mod upload_details {
        use super::*;
        use crate::fireshare::{FolderRule, Game, Tag};

        fn options() -> FireshareOptions {
            let game = |id, name: &str| Game { id, name: name.into() };
            let tag = |id, name: &str| Tag { id, name: name.into(), color: None };
            FireshareOptions {
                default_folder: Some("uploads".into()),
                games: vec![game(2, "Deadlock"), game(3, "Dota 2")],
                tags: vec![tag(1, "anna"), tag(2, "ben")],
                folder_rules: vec![FolderRule { folder: "Deadlock".into(), game_id: 2 }],
            }
        }

        fn highlight(people: &[&str]) -> HighlightRecord {
            let data = with_suggestion();
            let r = record(data.path());
            HighlightRecord { title: "Ace!".into(), people: people.iter().map(|p| (*p).to_owned()).collect(), ..r }
        }

        fn game(picked: Option<u32>, remembered: Option<u32>) -> GameChoice {
            GameChoice { picked, remembered }
        }

        #[test]
        fn a_picked_game_wins_over_the_remembered_one_and_brings_its_folder() {
            let meta = upload_meta(&options(), &highlight(&["anna", "ben"]), game(Some(2), Some(3)));
            assert_eq!(meta.title.as_deref(), Some("Ace!"));
            assert_eq!((meta.game_id, meta.folder.as_deref()), (Some(2), Some("Deadlock")));
            assert_eq!(meta.tag_ids, [1, 2]);
        }

        #[test]
        fn picking_no_game_uploads_without_one() {
            let meta = upload_meta(&options(), &highlight(&[]), game(Some(0), Some(2)));
            assert_eq!((meta.game_id, meta.folder), (None, None));
        }

        #[test]
        fn without_a_pick_the_remembered_game_is_used() {
            let meta = upload_meta(&options(), &highlight(&[]), game(None, Some(3)));
            // Dota 2 has no folder rule: the server's default folder.
            assert_eq!((meta.game_id, meta.folder), (Some(3), None));
        }

        #[test]
        fn a_game_the_server_no_longer_has_is_left_out_with_its_folder() {
            let mut opts = options();
            opts.folder_rules.push(FolderRule { folder: "Old".into(), game_id: 9 });
            for choice in [game(Some(9), None), game(None, Some(9)), game(None, None)] {
                let meta = upload_meta(&opts, &highlight(&[]), choice);
                assert_eq!((meta.game_id, meta.folder), (None, None), "{choice:?}");
            }
        }

        #[test]
        fn a_person_who_is_no_longer_a_tag_is_skipped() {
            let meta = upload_meta(&options(), &highlight(&["carl", "ben"]), game(None, None));
            assert_eq!(meta.tag_ids, [2]);
        }
    }
}
