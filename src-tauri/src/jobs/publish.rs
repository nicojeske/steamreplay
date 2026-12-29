//! Highlight publish: approving a Suggestion (or an ignored record) exports its clip and keeps the
//! record (ADR 0002: no clip, no Highlight), then, if Fireshare is connected and an upload was asked
//! for, uploads the clip and stores the link on the record. Upload and Retry from a row run the same
//! job from the upload step.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use super::{Ctx, Exporter, JobEvent, JobPhase, blocking, not_connected};
use crate::fireshare::{Client, ClipFacts, FireshareOptions, UploadMeta, UploadResult};
use crate::media::clip_export::{self, highlight_request};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{self, HighlightRecord, Status, TitledSegments, Unapproved};
use steamreplay_core::ledger::LoggedSound;

/// The approve step: what the person confirmed in the picker.
pub struct Approval {
    pub exporter: Arc<dyn Exporter>,
    /// The status the app read the record with.
    pub expected: Status,
    pub saved: TitledSegments,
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
    /// The offset of the video time that the segments to save and the job's record are in.
    pub offset_s: f64,
    pub id: String,
    /// Approve first; `None` starts at the upload step (Upload or Retry from a row).
    pub approve: Option<Approval>,
    /// Upload once the record is kept, if Fireshare is connected; `None`: no upload.
    pub upload: Option<GameChoice>,
}

/// The Highlight publishes running now, by record, so that Undo can cancel one and wait for it to
/// end. Jobs of the same record run one after another.
#[derive(Default, Clone)]
pub struct Publishing {
    records: Arc<Mutex<HashMap<String, Slot>>>,
}

#[derive(Default)]
struct Slot {
    /// Held by the job of the record that runs, and by Undo while it restores.
    turn: Arc<tokio::sync::Mutex<()>>,
    /// The jobs of the record that are running or waiting for their turn, by number.
    jobs: Vec<(u64, CancellationToken)>,
}

/// A registered job of a record: see [`Publishing::enter`].
pub struct Entry {
    publishing: Publishing,
    key: String,
    number: u64,
}

impl Entry {
    /// Runs `job` to its end, after the record's earlier jobs, unless it was cancelled meanwhile.
    pub async fn publish(self, ctx: &Ctx, job: Publish) -> JobEvent {
        let turn = self.publishing.slot(&self.key, |slot| slot.turn.clone());
        let _turn = turn.lock().await;
        if ctx.cancel.is_cancelled() { JobEvent::Cancelled } else { run(ctx, job).await }
    }
}

impl Drop for Entry {
    fn drop(&mut self) {
        self.publishing.slot(&self.key, |slot| slot.jobs.retain(|(n, _)| *n != self.number));
        self.publishing.release(&self.key);
    }
}

fn key(recording: &str, id: &str) -> String {
    format!("{recording}\n{id}")
}

impl Publishing {
    fn slot<T>(&self, key: &str, f: impl FnOnce(&mut Slot) -> T) -> T {
        f(self.records.lock().expect("publishing lock").entry(key.to_owned()).or_default())
    }

    /// Registers a job of the record with its cancel token, so that Undo reaches it from now on,
    /// while the job is still being set up. Run it with [`Entry::publish`]; dropping it unregisters it.
    pub fn enter(&self, recording: &str, id: &str, cancel: CancellationToken) -> Entry {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let (key, number) = (key(recording, id), NEXT.fetch_add(1, Ordering::Relaxed));
        self.slot(&key, |slot| slot.jobs.push((number, cancel)));
        Entry { publishing: self.clone(), key, number }
    }

    /// Runs `job` to its end and returns the end event (also the cancelled or failed one).
    #[cfg(test)]
    pub async fn publish(&self, ctx: &Ctx, job: Publish) -> JobEvent {
        self.enter(&job.recording, &job.id, ctx.cancel.clone()).publish(ctx, job).await
    }

    /// Forgets the record's slot once no job holds it and nobody waits for its turn.
    fn release(&self, key: &str) {
        let mut records = self.records.lock().expect("publishing lock");
        if records.get(key).is_some_and(|slot| slot.jobs.is_empty() && Arc::strong_count(&slot.turn) == 1) {
            records.remove(key);
        }
    }

    /// Undo of an approve: cancels the record's running job (its export or upload) and waits for it
    /// to end, then, if the record is kept, puts it back among the suggestions with `before`, the
    /// range and title it had (its clip is deleted). Returns the restored record; `None` when the
    /// record isn't kept (the job was cancelled before it kept it), so nothing changed. A restored
    /// record that still has a link is on Fireshare anyway.
    pub async fn undo(
        &self,
        data_dir: &Path,
        recording: &str,
        offset_s: f64,
        id: &str,
        before: &TitledSegments,
    ) -> AppResult<Option<HighlightRecord>> {
        let key = key(recording, id);
        self.slot(&key, |slot| slot.jobs.iter().for_each(|(_, cancel)| cancel.cancel()));
        let (data_dir, recording, id, before) =
            (data_dir.to_owned(), recording.to_owned(), id.to_owned(), before.clone());
        self.in_turn(&key, move || match find(&data_dir, &recording, offset_s, &id)? {
            Some((r, _)) if r.status == Status::Kept => {
                highlights::restore(&data_dir, &recording, offset_s, &id, Some(&before)).map(Some)
            }
            _ => Ok(None),
        })
        .await
    }

    /// Undo of an un-approve (see [`highlights::undo_unapprove`]). If the record is being approved
    /// again, waits for that job to end: both would write the same clip file.
    pub async fn undo_unapprove(
        &self,
        data_dir: &Path,
        recording: &str,
        offset_s: f64,
        unapproved: Unapproved,
    ) -> AppResult<HighlightRecord> {
        let (data_dir, recording) = (data_dir.to_owned(), recording.to_owned());
        let key = key(&recording, &unapproved.record.id);
        self.in_turn(&key, move || highlights::undo_unapprove(&data_dir, &recording, offset_s, &unapproved)).await
    }

    /// Does `work` on the record once the jobs before it have ended; later jobs wait for it.
    async fn in_turn<T: Send + 'static>(
        &self,
        key: &str,
        work: impl FnOnce() -> AppResult<T> + Send + 'static,
    ) -> AppResult<T> {
        let turn = self.slot(key, |slot| slot.turn.clone());
        let done = {
            let _turn = turn.lock().await;
            blocking(work).await
        };
        drop(turn);
        self.release(key);
        done
    }
}

/// Runs the steps of `job`.
async fn run(ctx: &Ctx, job: Publish) -> JobEvent {
    let Publish { recording, offset_s, id, approve, upload } = job;
    let mut record = None;
    if let Some(approval) = approve {
        match keep(ctx, &recording, offset_s, &id, approval).await {
            Ok(kept) => record = Some(kept),
            Err(e) => return JobEvent::stopped(JobPhase::Export, e, None),
        }
    }
    let Some(game) = upload else { return JobEvent::Done { record, export: None, upload: None } };
    let Some(client) = &ctx.fireshare else {
        // An approve without Fireshare connected keeps the Highlight and uploads nothing; an upload
        // from a row has nowhere to go.
        return match record {
            Some(_) => JobEvent::Done { record, export: None, upload: None },
            None => JobEvent::stopped(JobPhase::Upload, not_connected(), None),
        };
    };
    match send(ctx, client, &recording, offset_s, &id, game).await {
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
async fn send(
    ctx: &Ctx,
    client: &Client,
    recording: &str,
    offset_s: f64,
    id: &str,
    game: GameChoice,
) -> AppResult<Sent> {
    if ctx.cancel.is_cancelled() {
        return Err(AppError::Cancelled);
    }
    let found = blocking({
        let (data_dir, recording, id) = (ctx.data_dir.clone(), recording.to_owned(), id.to_owned());
        move || find(&data_dir, &recording, offset_s, &id)
    })
    .await?;
    let (current, start_s) = match found {
        Some((record, start_s)) => (Some(record), start_s),
        None => (None, None),
    };
    let clip = match &current {
        Some(HighlightRecord { status: Status::Kept, clip: Some(clip), .. }) => PathBuf::from(clip),
        _ => {
            log::info!("not uploading highlight {id} of {recording}: it is no longer kept");
            return Ok(Sent { record: current, upload: None });
        }
    };
    let current = current.expect("a kept record");
    (ctx.report)(JobEvent::running(JobPhase::Upload, 0.0));
    let options = ctx.upload_options(client).await?;
    let start = start_s.map(|start_s| (recording, start_s));
    let known = ctx.clip_facts(client, &clip, start, Some(&options)).await?;
    let meta = upload_meta(&options, &current, game, facts(&current, known));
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
        let (data_dir, recording, id, url) =
            (ctx.data_dir.clone(), recording.to_owned(), id.to_owned(), upload.url.clone());
        move || highlights::record_upload(&data_dir, &recording, offset_s, &id, &url)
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

/// The record as stored now, and how long after the Recording's start it starts (`None` where the file doesn't
/// say); `None` if the record is gone.
fn find(
    data_dir: &Path,
    recording: &str,
    offset_s: f64,
    id: &str,
) -> AppResult<Option<(HighlightRecord, Option<f64>)>> {
    let mut file = match highlights::load(data_dir, recording, offset_s) {
        Ok(file) => file,
        Err(AppError::NotFound(_)) => return Ok(None),
        Err(e) => return Err(e),
    };
    let Some(at) = file.records.iter().position(|r| r.id == id) else { return Ok(None) };
    let start_s = file.stored_start(&file.records[at], offset_s);
    Ok(Some((file.records.swap_remove(at), start_s)))
}

/// What the upload of a Highlight says besides what the person chose.
fn facts(record: &HighlightRecord, known: ClipFacts) -> ClipFacts {
    ClipFacts { kind: Some(record.kind), reason: Some(record.reason.clone()), quote: record.quote.clone(), ..known }
}

/// The upload details of a Highlight: its title; the picked game, else the one remembered for the
/// Steam game, if the server still has it, with that game's folder rule; the people as the server's
/// current tag ids. A person the server has no tag for any more is skipped.
pub fn upload_meta(
    options: &FireshareOptions,
    record: &HighlightRecord,
    game: GameChoice,
    facts: ClipFacts,
) -> UploadMeta {
    upload_meta_of(options, &record.title, &record.people, game, facts)
}

/// [`upload_meta`] of something that isn't a record, such as a running gag's video.
pub fn upload_meta_of(
    options: &FireshareOptions,
    title: &str,
    people: &[String],
    game: GameChoice,
    facts: ClipFacts,
) -> UploadMeta {
    let game_id = game.picked.or(game.remembered).filter(|g| options.games.iter().any(|known| known.id == *g));
    let folder = game_id.and_then(|g| options.folder_rules.iter().find(|r| r.game_id == g)).map(|r| r.folder.clone());
    let tag_ids = people
        .iter()
        .filter_map(|name| {
            let tag = options.tags.iter().find(|t| t.name == *name);
            if tag.is_none() {
                log::warn!("not tagging {name}: the Fireshare server has no such tag any more");
            }
            tag.map(|t| t.id)
        })
        .collect();
    UploadMeta { title: Some(title.to_owned()), game_id, tag_ids, folder, facts }
}

/// Exports the clip and keeps the record (see [`highlights::approve`]); a failed or cancelled export
/// changes nothing.
async fn keep(ctx: &Ctx, recording: &str, offset_s: f64, id: &str, approval: Approval) -> AppResult<HighlightRecord> {
    (ctx.report)(JobEvent::running(JobPhase::Export, 0.0));
    let Approval { exporter, expected, saved, people } = approval;
    let (data_dir, recording, id, job) = (ctx.data_dir.clone(), recording.to_owned(), id.to_owned(), ctx.export_job());
    let report = ctx.report.clone();
    // `approve` calls its exporter on this thread and keeps the record once the clip is written.
    let runtime = tokio::runtime::Handle::current();
    blocking(move || {
        let out = highlights::clip_path(&data_dir, &recording, &id);
        let mut tracks_unreadable = false;
        let kept = highlights::approve(&data_dir, &recording, offset_s, &id, expected, &saved, &people, |clip| {
            let clip = runtime.block_on(exporter.export(&highlight_request(clip), &job))?;
            tracks_unreadable = clip.sound == LoggedSound::TracksUnreadable;
            Ok(())
        });
        if kept.is_ok() && tracks_unreadable {
            report(JobEvent::TracksUnreadable);
        }
        // Also what goes wrong around the export, e.g. the drive being full.
        kept.map_err(|e| clip_export::plain_error(e, out.parent().expect("a clip path has a folder")))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::stub::{self, Stub};
    use super::*;
    use crate::fireshare::test_server::{HOLD, chunks_field, field, mock, test_client};
    use crate::fireshare::you::Choice;
    use crate::media::clip_export::tests::with_ffmpeg;
    use steamreplay_core::app::You;
    use steamreplay_core::highlights::{Kind, Segment, Suggestion};
    use steamreplay_testkit::clip_file::{self, CLIP_WITH_TRACKS};

    const RECORDING: &str = "1/bg/bg_1_20261015_210120";
    const CLIP: &[u8] = b"0123456789";

    /// A data folder with one suggestion, `h1`, covering 1 to 8 s of the recording.
    fn with_suggestion() -> tempfile::TempDir {
        let data = tempfile::tempdir().unwrap();
        let batch = [Suggestion {
            segments: vec![Segment { start_s: 1.0, end_s: 8.0 }],
            kind: Kind::Funny,
            title: "Ace".into(),
            reason: "laughter".into(),
            quote: None,
            rank: 3,
        }];
        highlights::add_suggestions(data.path(), RECORDING, 0.0, "test", "2026-10-15T22:00:00+00:00", &batch, true)
            .unwrap();
        data
    }

    fn saved() -> TitledSegments {
        TitledSegments { segments: vec![Segment { start_s: 2.0, end_s: 7.0 }], title: "Ace!".into() }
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
        Publish {
            recording: RECORDING.into(),
            offset_s: 0.0,
            id: "h1".into(),
            approve: Some(approval(stub, &["anna"])),
            upload,
        }
    }

    fn record(data: &Path) -> HighlightRecord {
        highlights::list(data, RECORDING, 0.0).unwrap().records.into_iter().find(|r| r.id == "h1").unwrap()
    }

    #[tokio::test]
    async fn approving_without_fireshare_keeps_the_record_with_its_clip_and_uploads_nothing() {
        let data = with_suggestion();
        let (ctx, events) = stub::ctx(data.path(), None);
        let end = Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), Some(GameChoice::default()))).await;
        let JobEvent::Done { record: Some(done), export: None, upload: None } = end else { panic!("{end:?}") };
        assert_eq!(done, record(data.path()));
        assert_eq!(
            (done.status, done.title.as_str(), done.people.as_slice()),
            (Status::Kept, "Ace!", &["anna".to_owned()][..])
        );
        assert_eq!(std::fs::read(done.clip.unwrap()).unwrap(), CLIP);
        let events = events.lock().unwrap();
        assert!(matches!(events.first(), Some(JobEvent::Running { phase: JobPhase::Export, .. })), "{events:?}");
        assert!(!events.iter().any(|e| matches!(e, JobEvent::Running { phase: JobPhase::Upload, .. })), "{events:?}");
    }

    #[tokio::test]
    async fn approving_says_that_the_clip_has_only_the_mix_once_it_is_kept() {
        let data = with_suggestion();
        let (ctx, events) = stub::ctx(data.path(), None);
        let end = Publishing::default().publish(&ctx, approve(Stub::WritesMixAlone, None)).await;
        assert!(matches!(end, JobEvent::Done { record: Some(_), .. }), "{end:?}");
        let told = events.lock().unwrap().iter().filter(|e| matches!(e, JobEvent::TracksUnreadable)).count();
        assert_eq!(told, 1);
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

    fn picked(game: u32) -> Option<GameChoice> {
        Some(GameChoice { picked: Some(game), remembered: None })
    }

    #[tokio::test]
    async fn approving_with_an_upload_stores_the_link_on_the_record() {
        let data = with_suggestion();
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), picked(2))).await;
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
        assert!(
            phases[..first_upload].iter().all(|p| *p == JobPhase::Export)
                && phases[first_upload..].iter().all(|p| *p == JobPhase::Upload),
            "{phases:?}"
        );
    }

    /// Uploads the clip of `h1` as it is stored now, with video time starting `offset_s` in; what the server got.
    async fn sent(data: &Path, offset_s: f64) -> Vec<String> {
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data, Some(test_client(&base)));
        let end = Publishing::default().publish(&ctx, Publish { offset_s, ..upload_only() }).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        seen.lock().unwrap().clone()
    }

    /// Writes `h1`'s fields `changes` straight into the file.
    fn store(data: &Path, changes: serde_json::Value) {
        let path = highlights::path(data, RECORDING);
        let mut file: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let record = file["records"][0].as_object_mut().unwrap();
        record.extend(changes.as_object().unwrap().clone());
        std::fs::write(&path, file.to_string()).unwrap();
    }

    #[tokio::test]
    async fn an_upload_says_when_the_highlight_was_recorded_and_why_it_was_picked() {
        let data = with_suggestion();
        store(data.path(), serde_json::json!({"quote": "Was war das denn?"}));
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(b"why  picked"), None)).await;
        // Trimmed by 6 s since, which moves video time and nothing else.
        let seen = sent(data.path(), 6.0).await;
        assert_eq!(chunks_field(&seen, "recordedAt").as_deref(), Some("2026-10-15T21:01:22.000+00:00"));
        assert_eq!(chunks_field(&seen, "kind").as_deref(), Some("funny"));
        assert_eq!(chunks_field(&seen, "reason").as_deref(), Some("laughter"));
        assert_eq!(chunks_field(&seen, "quote").as_deref(), Some("Was war das denn?"));
    }

    #[tokio::test]
    async fn an_upload_leaves_out_what_the_highlight_does_not_say() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(b"no   reason"), None)).await;
        store(data.path(), serde_json::json!({"kind": "hype", "reason": " "}));
        let seen = sent(data.path(), 0.0).await;
        assert_eq!(chunks_field(&seen, "kind").as_deref(), Some("hype"), "as stored now");
        assert_eq!((chunks_field(&seen, "reason"), chunks_field(&seen, "quote")), (None, None));
    }

    #[tokio::test]
    async fn the_options_of_an_upload_bring_the_name_of_you_are_up_to_date() {
        let data = with_suggestion();
        let renamed: &str = r#"{"default_folder":null,"persons":[{"id":3,"name":"Anna"}]}"#;
        let (base, _) = mock(vec![(200, renamed), (200, r#"{"exists":true,"url":"/w/abc"}"#)]).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let chosen = stub::chosen(You { person_id: 3, name: "Ana".into(), server: base.clone() });
        ctx.you = chosen.clone();
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), Some(GameChoice::default()))).await;
        assert_eq!(chosen.stored(), Some(You { person_id: 3, name: "Anna".into(), server: base }));
    }

    #[tokio::test]
    async fn a_clip_the_server_already_has_gets_its_link_stored() {
        let data = with_suggestion();
        let (base, seen) = mock(vec![(200, OPTIONS), (200, r#"{"exists":true,"url":"/w/abc"}"#)]).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = Publishing::default().publish(&ctx, approve(Stub::Writes(b"already there"), picked(2))).await;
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
        let end = Publishing::default().publish(&ctx, approve(Stub::Writes(b"refused"), picked(2))).await;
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
        let end = Publishing::default().publish(&ctx, approve(Stub::Fails, picked(2))).await;
        // ffmpeg's own text goes to the log, not to the person.
        let JobEvent::Failed { phase: JobPhase::Export, error: AppError::Ffmpeg(message), .. } = &end else {
            panic!("{end:?}")
        };
        assert!(message.text.starts_with("ffmpeg couldn't write the clip."), "{message}");
        assert_eq!(std::fs::read(highlights::path(data.path(), RECORDING)).unwrap(), before);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_highlight_with_tracks_is_uploaded_naming_the_you_are_person() {
        let Some(paths) = with_ffmpeg::ffmpeg_or_skip() else { return };
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        let clip = PathBuf::from(record(data.path()).clip.unwrap());
        clip_file::with_streams(&paths.ffmpeg, &clip, 1.0, &CLIP_WITH_TRACKS);
        let (base, seen) =
            mock(vec![(200, stub::PERSONS), (200, r#"{"exists":false}"#), (201, r#"{"status":"accepted"}"#)]).await;
        let (mut ctx, _) = stub::ctx(data.path(), Some(test_client(&base).with_chunks_of(1 << 20)));
        ctx.ffmpeg = Some(paths);
        ctx.you = stub::chosen(You { person_id: 4, name: "Ben".into(), server: base });
        let end = Publishing::default().publish(&ctx, upload_only()).await;
        assert!(matches!(end, JobEvent::Done { upload: Some(_), .. }), "{end:?}");
        assert_eq!(chunks_field(&seen.lock().unwrap(), "recorder_id").as_deref(), Some("4"));
    }

    /// Upload or Retry from a row: the job from the upload step, with the game remembered for the Steam game.
    fn upload_only() -> Publish {
        let game = GameChoice { picked: None, remembered: Some(2) };
        Publish { recording: RECORDING.into(), offset_s: 0.0, id: "h1".into(), approve: None, upload: Some(game) }
    }

    #[tokio::test]
    async fn retry_after_un_approve_uploads_nothing() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        highlights::unapprove(data.path(), RECORDING, 0.0, "h1").unwrap();
        let (base, seen) = mock(vec![]).await;
        let (ctx, events) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = Publishing::default().publish(&ctx, upload_only()).await;
        let JobEvent::Done { record: Some(r), upload: None, .. } = end else { panic!("{end:?}") };
        assert_eq!((r.status, r.fireshare_url), (Status::Ignored, None));
        assert!(seen.lock().unwrap().is_empty());
        assert!(events.lock().unwrap().is_empty(), "{:?}", events.lock().unwrap());
    }

    #[tokio::test]
    async fn upload_from_a_row_without_fireshare_fails_and_leaves_the_record_as_it_is() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        let end = Publishing::default().publish(&ctx, upload_only()).await;
        let JobEvent::Failed { phase: JobPhase::Upload, error, .. } = end else { panic!("{end:?}") };
        assert!(error.to_string().contains("not connected"), "{error}");
        assert_eq!(record(data.path()).status, Status::Kept);
    }

    #[tokio::test]
    async fn upload_from_a_row_uses_the_title_and_people_the_record_has_now() {
        let data = with_suggestion();
        let (ctx, _) = stub::ctx(data.path(), None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        // Re-approved meanwhile with another title and people.
        highlights::unapprove(data.path(), RECORDING, 0.0, "h1").unwrap();
        let again = Approval {
            expected: Status::Ignored,
            saved: TitledSegments { title: "Ace again".into(), ..saved() },
            ..approval(Stub::Writes(b"0123456789ab"), &["ben"])
        };
        Publishing::default().publish(&ctx, Publish { approve: Some(again), ..approve(Stub::Fails, None) }).await;
        let (base, seen) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        let end = Publishing::default().publish(&ctx, upload_only()).await;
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
            if matches!(e, JobEvent::Running { phase: JobPhase::Upload, fraction, .. } if fraction > 0.0) {
                once.call_once(|| {
                    highlights::unapprove(&dir, RECORDING, 0.0, "h1").unwrap();
                });
            }
        });
        let end = Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), picked(2))).await;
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
                persons: Vec::new(),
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
            let meta =
                upload_meta(&options(), &highlight(&["anna", "ben"]), game(Some(2), Some(3)), ClipFacts::default());
            assert_eq!(meta.title.as_deref(), Some("Ace!"));
            assert_eq!((meta.game_id, meta.folder.as_deref()), (Some(2), Some("Deadlock")));
            assert_eq!(meta.tag_ids, [1, 2]);
        }

        #[test]
        fn picking_no_game_uploads_without_one() {
            let meta = upload_meta(&options(), &highlight(&[]), game(Some(0), Some(2)), ClipFacts::default());
            assert_eq!((meta.game_id, meta.folder), (None, None));
        }

        #[test]
        fn without_a_pick_the_remembered_game_is_used() {
            let meta = upload_meta(&options(), &highlight(&[]), game(None, Some(3)), ClipFacts::default());
            // Dota 2 has no folder rule: the server's default folder.
            assert_eq!((meta.game_id, meta.folder), (Some(3), None));
        }

        #[test]
        fn a_game_the_server_no_longer_has_is_left_out_with_its_folder() {
            let mut opts = options();
            opts.folder_rules.push(FolderRule { folder: "Old".into(), game_id: 9 });
            for choice in [game(Some(9), None), game(None, Some(9)), game(None, None)] {
                let meta = upload_meta(&opts, &highlight(&[]), choice, ClipFacts::default());
                assert_eq!((meta.game_id, meta.folder), (None, None), "{choice:?}");
            }
        }

        #[test]
        fn a_person_who_is_no_longer_a_tag_is_skipped() {
            let meta = upload_meta(&options(), &highlight(&["carl", "ben"]), game(None, None), ClipFacts::default());
            assert_eq!(meta.tag_ids, [2]);
        }
    }

    /// A context whose events also go down the returned channel, to wait for one.
    fn watched(data: &Path, fireshare: Option<Client>) -> (Ctx, tokio::sync::mpsc::UnboundedReceiver<JobEvent>) {
        let (mut ctx, _) = stub::ctx(data, fireshare);
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        ctx.report = Arc::new(move |e| {
            let _ = tx.send(e);
        });
        (ctx, rx)
    }

    async fn wait_for(rx: &mut tokio::sync::mpsc::UnboundedReceiver<JobEvent>, phase: JobPhase) {
        while let Some(e) = rx.recv().await {
            if matches!(e, JobEvent::Running { phase: p, fraction, .. } if p == phase && (phase == JobPhase::Export || fraction > 0.0))
            {
                return;
            }
        }
        panic!("the job ended before its {phase:?} phase");
    }

    fn before() -> TitledSegments {
        TitledSegments { segments: vec![Segment { start_s: 1.0, end_s: 8.0 }], title: "Ace".into() }
    }

    #[tokio::test]
    async fn undo_before_the_job_starts_cancels_it_and_changes_nothing() {
        let data = with_suggestion();
        let file_before = std::fs::read(highlights::path(data.path(), RECORDING)).unwrap();
        let publishing = Publishing::default();
        let (ctx, _) = stub::ctx(data.path(), None);
        // The job is registered, its setup is still running.
        let entry = publishing.enter(RECORDING, "h1", ctx.cancel.clone());
        let restored = publishing.undo(data.path(), RECORDING, 0.0, "h1", &before()).await.unwrap();
        assert_eq!(restored, None);
        let end = entry.publish(&ctx, approve(Stub::Writes(CLIP), picked(2))).await;
        assert!(matches!(end, JobEvent::Cancelled), "{end:?}");
        assert_eq!(std::fs::read(highlights::path(data.path(), RECORDING)).unwrap(), file_before);
        assert!(!highlights::clip_path(data.path(), RECORDING, "h1").exists());
    }

    #[tokio::test]
    async fn a_record_has_no_slot_once_no_job_holds_it() {
        let data = with_suggestion();
        let publishing = Publishing::default();
        let (ctx, _) = stub::ctx(data.path(), None);
        publishing.publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        publishing.undo(data.path(), RECORDING, 0.0, "h1", &before()).await.unwrap();
        drop(publishing.enter(RECORDING, "h1", CancellationToken::new()));
        assert_eq!(publishing.records.lock().unwrap().len(), 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn undo_while_saving_cancels_the_job_and_changes_nothing() {
        let data = with_suggestion();
        let file_before = std::fs::read(highlights::path(data.path(), RECORDING)).unwrap();
        let publishing = Publishing::default();
        let (ctx, mut rx) = watched(data.path(), None);
        let job = tokio::spawn({
            let publishing = publishing.clone();
            async move { publishing.publish(&ctx, approve(Stub::Hangs, picked(2))).await }
        });
        wait_for(&mut rx, JobPhase::Export).await;
        let restored = publishing.undo(data.path(), RECORDING, 0.0, "h1", &before()).await.unwrap();
        assert_eq!(restored, None);
        assert!(matches!(job.await.unwrap(), JobEvent::Cancelled));
        assert_eq!(std::fs::read(highlights::path(data.path(), RECORDING)).unwrap(), file_before);
        assert!(!highlights::clip_path(data.path(), RECORDING, "h1").exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn undo_while_uploading_cancels_the_upload_then_restores_the_record() {
        let data = with_suggestion();
        let (base, _) = mock(vec![(200, OPTIONS), (200, r#"{"exists":false}"#), (HOLD, "")]).await;
        let publishing = Publishing::default();
        let (ctx, mut rx) = watched(data.path(), Some(test_client(&base)));
        let job = tokio::spawn({
            let publishing = publishing.clone();
            async move { publishing.publish(&ctx, approve(Stub::Writes(b"held upload"), picked(2))).await }
        });
        wait_for(&mut rx, JobPhase::Upload).await;
        let restored = publishing.undo(data.path(), RECORDING, 0.0, "h1", &before()).await.unwrap().expect("restored");
        assert!(matches!(job.await.unwrap(), JobEvent::Cancelled));
        assert_eq!(restored, record(data.path()));
        assert_eq!(restored.status, Status::Suggested);
        assert_eq!((restored.start_s(), restored.end_s(), restored.title.as_str()), (1.0, 8.0, "Ace"));
        assert_eq!((restored.clip, restored.fireshare_url), (None, None));
        assert!(!highlights::clip_path(data.path(), RECORDING, "h1").exists());
    }

    #[tokio::test]
    async fn undo_after_the_upload_restores_the_record_and_keeps_its_link() {
        let data = with_suggestion();
        let (base, _) = mock([vec![(200, OPTIONS)], UPLOAD.to_vec()].concat()).await;
        let publishing = Publishing::default();
        let (ctx, _) = stub::ctx(data.path(), Some(test_client(&base)));
        publishing.publish(&ctx, approve(Stub::Writes(b"0123456789cd"), picked(2))).await;
        let restored = publishing.undo(data.path(), RECORDING, 0.0, "h1", &before()).await.unwrap().expect("restored");
        assert_eq!(restored.status, Status::Suggested);
        assert!(restored.fireshare_url.is_some(), "the video is still on Fireshare");
    }

    /// `h1` approved and un-approved again, with a clip of `CLIP` set aside.
    async fn unapproved(data: &Path) -> Unapproved {
        let (ctx, _) = stub::ctx(data, None);
        Publishing::default().publish(&ctx, approve(Stub::Writes(CLIP), None)).await;
        highlights::unapprove(data, RECORDING, 0.0, "h1").unwrap()
    }

    /// Approving `h1` once more after it was un-approved.
    fn approve_again(stub: Stub) -> Publish {
        let again = Approval { expected: Status::Ignored, ..approval(stub, &["ben"]) };
        Publish { approve: Some(again), ..approve(Stub::Fails, None) }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn undoing_an_un_approve_waits_for_an_approve_under_way_and_spares_its_new_clip() {
        let data = with_suggestion();
        let unapproved = unapproved(data.path()).await;
        let publishing = Publishing::default();
        // The approve has its turn, but hasn't exported yet.
        let (ctx, _) = stub::ctx(data.path(), None);
        let entry = publishing.enter(RECORDING, "h1", ctx.cancel.clone());
        let turn = publishing.slot(&entry.key, |slot| slot.turn.clone()).lock_owned().await;
        let undo = tokio::spawn({
            let (publishing, dir, unapproved) = (publishing.clone(), data.path().to_owned(), unapproved.clone());
            async move { publishing.undo_unapprove(&dir, RECORDING, 0.0, unapproved).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert_eq!(record(data.path()).status, Status::Ignored);
        let end = run(&ctx, approve_again(Stub::Writes(b"new clip"))).await;
        assert!(matches!(end, JobEvent::Done { .. }), "{end:?}");
        drop((turn, entry));

        let refused = undo.await.unwrap().unwrap_err();
        assert!(matches!(refused, AppError::Conflict(_)), "{refused:?}");
        let kept = record(data.path());
        assert_eq!((kept.status, kept.people), (Status::Kept, vec!["ben".to_owned()]));
        assert_eq!(std::fs::read(kept.clip.unwrap()).unwrap(), b"new clip");
    }

    #[tokio::test]
    async fn undoing_an_un_approve_works_after_approving_again_failed() {
        let data = with_suggestion();
        let unapproved = unapproved(data.path()).await;
        let publishing = Publishing::default();
        let (ctx, _) = stub::ctx(data.path(), None);
        let end = publishing.publish(&ctx, approve_again(Stub::Fails)).await;
        assert!(matches!(end, JobEvent::Failed { .. }), "{end:?}");

        let back = publishing.undo_unapprove(data.path(), RECORDING, 0.0, unapproved).await.unwrap();
        assert_eq!((back.status, &back), (Status::Kept, &record(data.path())));
        assert_eq!(std::fs::read(back.clip.unwrap()).unwrap(), CLIP);
    }
}
