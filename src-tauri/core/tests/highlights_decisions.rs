//! A person's decisions on a recording's records, through `highlights::ignore`, `approve`, `unapprove`
//! and their Undo.

use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{self, ClipRequest, HighlightRecord, Segment, Status, Suggestion, TitledSegments};

const ID: &str = "clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";

fn suggestion(start_s: f64) -> Suggestion {
    let value = serde_json::json!({
        "startS": start_s, "endS": start_s + 20.5, "kind": "fail", "title": "Knapp daneben",
        "reason": "Alle lachen", "quote": "Das war knapp", "rank": 4
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

/// A recording with suggestions at `starts`, as a gather run leaves it; returns the added records.
fn gathered(dir: &std::path::Path, starts: &[f64]) -> Vec<HighlightRecord> {
    let batch: Vec<Suggestion> = starts.iter().map(|&s| suggestion(s)).collect();
    highlights::add_suggestions(dir, ID, 0.0, "opus", AT, &batch, true).unwrap().added
}

fn on_disk(dir: &std::path::Path) -> String {
    std::fs::read_to_string(highlights::path(dir, ID)).unwrap()
}

fn listed(dir: &std::path::Path, id: &str) -> HighlightRecord {
    highlights::list(dir, ID, 0.0).unwrap().records.into_iter().find(|r| r.id == id).unwrap()
}

#[test]
fn ignoring_a_suggestion_keeps_every_field_but_its_status() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let before = added[0].clone();

    let ignored = highlights::ignore(dir.path(), ID, 0.0, &before.id).unwrap();

    assert_eq!(ignored.status, Status::Ignored);
    assert_eq!(ignored, HighlightRecord { status: Status::Ignored, ..before.clone() });
    assert_eq!(listed(dir.path(), &before.id), ignored);
}

#[test]
fn restoring_an_ignored_suggestion_returns_the_file_to_what_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let before = on_disk(dir.path());

    highlights::ignore(dir.path(), ID, 0.0, &added[1].id).unwrap();
    let restored = highlights::restore(dir.path(), ID, 0.0, &added[1].id, None).unwrap();

    assert_eq!(restored, added[1]);
    assert_eq!(restored.status, Status::Suggested);
    assert_eq!(on_disk(dir.path()), before);
}

fn titled(start_s: f64, end_s: f64, title: &str) -> TitledSegments {
    TitledSegments { segments: vec![Segment { start_s, end_s }], title: title.to_owned() }
}

/// Writes a small clip that names its range, as the app's export would write the real one.
fn exporter(req: &ClipRequest) -> AppResult<()> {
    let ranges: Vec<String> = req.segments.iter().map(|s| format!("{}..{}", s.start_s, s.end_s)).collect();
    std::fs::write(req.out, format!("{} {}", ranges.join("+"), req.title)).unwrap();
    Ok(())
}

fn failing_exporter(_: &ClipRequest) -> AppResult<()> {
    Err(AppError::NotFound("part of the selection was removed by Steam".into()))
}

fn clip_text(record: &HighlightRecord) -> String {
    std::fs::read_to_string(record.clip.as_deref().expect("a clip")).unwrap()
}

#[test]
fn approving_a_suggestion_keeps_it_with_the_saved_range_title_and_its_clip() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let before = added[0].clone();

    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &before.id,
        Status::Suggested,
        &titled(98.5, 125.0, "Mein Titel"),
        &[],
        exporter,
    )
    .unwrap();

    let clip = kept.clip.clone().expect("a kept highlight has a clip");
    assert_eq!(
        kept,
        HighlightRecord {
            status: Status::Kept,
            segments: vec![Segment { start_s: 98.5, end_s: 125.0 }],
            title: "Mein Titel".into(),
            clip: Some(clip.clone()),
            ..before.clone()
        }
    );
    assert_eq!(listed(dir.path(), &before.id), kept);
    assert_eq!(clip_text(&kept), "98.5..125 Mein Titel");
    // The clip lives in the app-owned highlights folder, named after the recording and the record.
    let clip = std::path::Path::new(&clip);
    assert_eq!(clip.parent().unwrap(), dir.path().join("highlights").join("clips"));
    assert!(clip.file_name().unwrap().to_str().unwrap().contains(&before.id));
    assert_eq!(listed(dir.path(), &added[1].id), added[1]);
}

#[test]
fn approving_with_people_saves_them_on_the_kept_record_and_leaves_the_other_fields() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let before = added[0].clone();
    let people = vec!["Nico".to_owned(), "Jonas".to_owned()];

    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &before.id,
        Status::Suggested,
        &titled(98.5, 125.0, "Mein Titel"),
        &people,
        exporter,
    )
    .unwrap();

    let clip = kept.clip.clone().expect("a kept highlight has a clip");
    let expected = HighlightRecord {
        status: Status::Kept,
        segments: vec![Segment { start_s: 98.5, end_s: 125.0 }],
        title: "Mein Titel".into(),
        clip: Some(clip),
        people: people.clone(),
        ..before
    };
    assert_eq!(kept, expected);
    assert_eq!(listed(dir.path(), &kept.id), expected);
    assert_eq!(listed(dir.path(), &added[1].id), added[1]);
}

#[test]
fn approving_with_no_people_saves_an_empty_list() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);

    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &added[0].id,
        Status::Suggested,
        &titled(90.0, 130.0, "T"),
        &[],
        exporter,
    )
    .unwrap();

    assert_eq!(kept.people, Vec::<String>::new());
    assert_eq!(listed(dir.path(), &kept.id).people, Vec::<String>::new());
}

#[test]
fn approving_again_replaces_the_people_of_the_earlier_approval() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;
    let range = titled(90.0, 130.0, "T");
    let first = ["Nico".to_owned()];
    highlights::approve(dir.path(), ID, 0.0, id, Status::Suggested, &range, &first, exporter).unwrap();
    highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();

    let again = ["Jonas".to_owned()];
    let kept = highlights::approve(dir.path(), ID, 0.0, id, Status::Ignored, &range, &again, exporter).unwrap();

    assert_eq!(kept.people, again);
}

#[test]
fn a_failing_export_with_people_leaves_the_file_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let before = on_disk(dir.path());

    let people = ["Nico".to_owned()];
    let err = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &added[0].id,
        Status::Suggested,
        &titled(90.0, 130.0, "T"),
        &people,
        failing_exporter,
    )
    .err()
    .unwrap();

    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert_eq!(on_disk(dir.path()), before);
}

#[test]
fn a_failing_export_leaves_the_file_byte_identical_and_no_clip() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let before = on_disk(dir.path());

    let err = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &added[0].id,
        Status::Suggested,
        &titled(90.0, 130.0, "T"),
        &[],
        |req| {
            // A failed export may leave a partial file behind.
            std::fs::write(req.out, "half").unwrap();
            failing_exporter(req)
        },
    )
    .err()
    .unwrap();

    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert_eq!(on_disk(dir.path()), before);
    assert!(!highlights::clip_path(dir.path(), ID, &added[0].id).exists());
}

#[test]
fn un_approving_sets_the_clip_aside_until_it_is_discarded_and_keeps_the_saved_range_and_title() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let saved = titled(95.0, 128.0, "Gespeichert");
    let kept =
        highlights::approve(dir.path(), ID, 0.0, &added[0].id, Status::Suggested, &saved, &[], exporter).unwrap();
    let clip = kept.clip.clone().unwrap();

    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, &added[0].id).unwrap();
    let ignored = unapproved.record;

    assert_eq!(ignored, HighlightRecord { status: Status::Ignored, clip: None, ..kept });
    assert_eq!(
        (ignored.segments.as_slice(), ignored.title.as_str()),
        (&[Segment { start_s: 95.0, end_s: 128.0 }][..], "Gespeichert")
    );
    assert_eq!(listed(dir.path(), &added[0].id), ignored);
    assert!(!std::path::Path::new(&clip).exists());
    let file = on_disk(dir.path());
    assert!(!file.contains("\"clip\""));
    // The clip is only set aside, under a name the record doesn't have.
    let aside = clip_files(dir.path());
    assert!(aside.len() == 1 && !file.contains(&aside[0]), "{aside:?}");
    highlights::discard_set_aside(dir.path(), &unapproved.set_aside.unwrap().file);
    assert!(clip_files(dir.path()).is_empty());
}

/// Sets the modified time of `path` to `secs` seconds after the epoch.
fn touch(path: &std::path::Path, secs: u64) {
    let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
    std::fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
}

/// Every file below the highlights folder except the highlights files, by its name.
fn clip_files(dir: &std::path::Path) -> Vec<String> {
    fn walk(dir: &std::path::Path, out: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.path().is_dir() {
                walk(&entry.path(), out);
            } else {
                out.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    let mut out = Vec::new();
    walk(&dir.join("highlights"), &mut out);
    out.retain(|name| !name.ends_with(".json"));
    out
}

/// Record `id` kept with `saved`, tagged with Nico and uploaded.
fn kept_with_link(dir: &std::path::Path, id: &str, saved: &TitledSegments) -> HighlightRecord {
    highlights::approve(dir, ID, 0.0, id, Status::Suggested, saved, &["Nico".to_owned()], exporter).unwrap();
    highlights::record_upload(dir, ID, 0.0, id, LINK).unwrap()
}

#[test]
fn undoing_an_un_approve_puts_back_the_record_and_its_clip_as_they_were() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let kept = kept_with_link(dir.path(), &added[0].id, &titled(95.0, 128.0, "Gespeichert"));
    let clip = std::path::PathBuf::from(kept.clip.clone().unwrap());
    touch(&clip, 1_000);
    let json = || serde_json::from_str::<serde_json::Value>(&on_disk(dir.path())).unwrap();
    let before = json();

    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, &added[0].id).unwrap();
    let back = highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).unwrap();

    assert_eq!(back, kept);
    assert_eq!(json(), before);
    assert_eq!(clip_text(&back), "95..128 Gespeichert");
    let modified = std::fs::metadata(&clip).unwrap().modified().unwrap();
    assert_eq!(modified, std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000));
    assert_eq!(clip_files(dir.path()).len(), 1);
}

#[test]
fn an_un_approve_can_not_be_undone_once_the_record_was_approved_again_or_changed() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;
    kept_with_link(dir.path(), id, &titled(95.0, 128.0, "Eins"));
    let first = highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();
    let refused = || {
        let (file, clips) = (on_disk(dir.path()), clip_files(dir.path()));
        let err = highlights::undo_unapprove(dir.path(), ID, 0.0, &first).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!((on_disk(dir.path()), clip_files(dir.path())), (file, clips));
    };

    let again =
        highlights::approve(dir.path(), ID, 0.0, id, Status::Ignored, &titled(90.0, 140.0, "Zwei"), &[], exporter)
            .unwrap();
    refused();
    assert_eq!(clip_text(&again), "90..140 Zwei");

    // Un-approved once more, it is ignored as after the first time, but with the other range.
    let second = highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();
    refused();
    assert_eq!(clip_text(&highlights::undo_unapprove(dir.path(), ID, 0.0, &second).unwrap()), "90..140 Zwei");
    highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();
    highlights::restore(dir.path(), ID, 0.0, id, None).unwrap();
    refused();
}

#[test]
fn a_link_that_came_after_the_un_approve_stays_when_it_is_undone() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;
    let range = titled(95.0, 128.0, "T");
    let kept = highlights::approve(dir.path(), ID, 0.0, id, Status::Suggested, &range, &[], exporter).unwrap();
    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();
    highlights::record_upload(dir.path(), ID, 0.0, id, LINK).unwrap();

    let back = highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).unwrap();

    assert_eq!(back, HighlightRecord { fireshare_url: Some(LINK.into()), ..kept });
    assert_eq!(listed(dir.path(), id), back);
}

#[test]
fn an_un_approve_without_its_clip_can_not_be_undone() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let range = titled(95.0, 128.0, "T");
    let kept = kept_with_link(dir.path(), &added[0].id, &range);
    std::fs::remove_file(kept.clip.unwrap()).unwrap();
    kept_with_link(dir.path(), &added[1].id, &range);

    let never_had_one = highlights::unapprove(dir.path(), ID, 0.0, &added[0].id).unwrap();
    let discarded = highlights::unapprove(dir.path(), ID, 0.0, &added[1].id).unwrap();
    highlights::discard_set_aside(dir.path(), &discarded.set_aside.as_ref().unwrap().file);
    let before = on_disk(dir.path());

    assert_eq!(never_had_one.set_aside, None);
    for unapproved in [never_had_one, discarded] {
        let err = highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    }
    assert_eq!(on_disk(dir.path()), before);
}

#[test]
fn a_failure_on_the_way_never_leaves_a_kept_highlight_without_its_clip() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;
    let kept = kept_with_link(dir.path(), id, &titled(95.0, 128.0, "T"));
    // A folder where the highlights file is written first, so that every write fails.
    let no_write = std::path::PathBuf::from(format!("{}.tmp", highlights::path(dir.path(), ID).display()));
    // A file in place of the folder for clips set aside, so that none can be moved there.
    let no_move = dir.path().join("highlights").join("clips").join("set-aside");

    std::fs::create_dir(&no_write).unwrap();
    assert!(highlights::unapprove(dir.path(), ID, 0.0, id).is_err());
    std::fs::remove_dir(&no_write).unwrap();
    assert_eq!((listed(dir.path(), id), clip_text(&kept).as_str()), (kept.clone(), "95..128 T"));

    std::fs::write(&no_move, "").unwrap();
    let err = highlights::unapprove(dir.path(), ID, 0.0, id).unwrap_err();
    assert_eq!(err.to_string(), "Its clip could not be moved, perhaps because another program has it open");
    assert!(err.full().contains(kept.clip.as_deref().unwrap()), "{}", err.full());
    std::fs::remove_file(&no_move).unwrap();
    assert_eq!((listed(dir.path(), id), clip_text(&kept).as_str()), (kept.clone(), "95..128 T"));

    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();
    std::fs::create_dir(&no_write).unwrap();
    assert!(highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).is_err());
    std::fs::remove_dir(&no_write).unwrap();
    assert_eq!(listed(dir.path(), id), unapproved.record);
    // The clip is set aside as before, so Undo works once writing does.
    assert_eq!(highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).unwrap(), kept);
    assert_eq!(clip_text(&kept), "95..128 T");
}

#[test]
fn clips_left_set_aside_are_removed_at_the_start_and_the_kept_ones_stay() {
    let dir = tempfile::tempdir().unwrap();
    // Nothing was ever set aside.
    highlights::clear_set_aside(dir.path());
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let kept = kept_with_link(dir.path(), &added[0].id, &titled(95.0, 128.0, "Bleibt"));
    kept_with_link(dir.path(), &added[1].id, &titled(300.0, 320.0, "Geht"));
    highlights::unapprove(dir.path(), ID, 0.0, &added[1].id).unwrap();
    assert_eq!(clip_files(dir.path()).len(), 2);

    highlights::clear_set_aside(dir.path());

    assert_eq!(clip_files(dir.path()).len(), 1);
    assert_eq!(clip_text(&kept), "95..128 Bleibt");
}

#[test]
fn approving_again_with_a_new_range_replaces_the_clip() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;
    let first =
        highlights::approve(dir.path(), ID, 0.0, id, Status::Suggested, &titled(95.0, 128.0, "Eins"), &[], exporter)
            .unwrap();
    highlights::unapprove(dir.path(), ID, 0.0, id).unwrap();

    let again =
        highlights::approve(dir.path(), ID, 0.0, id, Status::Ignored, &titled(90.0, 140.0, "Zwei"), &[], exporter)
            .unwrap();

    assert_eq!(again.clip, first.clip);
    assert_eq!(clip_text(&again), "90..140 Zwei");
    assert_eq!(
        (again.status, again.start_s(), again.end_s(), again.title.as_str()),
        (Status::Kept, 90.0, 140.0, "Zwei")
    );
    highlights::clear_set_aside(dir.path());
    assert_eq!(clip_files(dir.path()).len(), 1);
}

#[test]
fn restoring_a_kept_highlight_deletes_its_clip_and_puts_back_the_range_and_title_passed() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let before = on_disk(dir.path());
    let r = &added[0];
    let kept =
        highlights::approve(dir.path(), ID, 0.0, &r.id, Status::Suggested, &titled(95.0, 128.0, "Neu"), &[], exporter)
            .unwrap();

    let earlier = TitledSegments { segments: r.segments.clone(), title: r.title.clone() };
    let restored = highlights::restore(dir.path(), ID, 0.0, &r.id, Some(&earlier)).unwrap();

    assert_eq!(&restored, r);
    assert!(!std::path::Path::new(&kept.clip.unwrap()).exists());
    assert_eq!(on_disk(dir.path()), before);
}

fn write_file(dir: &std::path::Path, content: &str) {
    let path = highlights::path(dir, ID);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// A record as another writer (a newer build, a hand edit) may have left it.
fn record(id: &str, status: &str) -> serde_json::Value {
    serde_json::json!({
        "id": id, "recording": ID, "segments": [{"startS": 100.50, "endS": 120.0}], "kind": "hype", "title": "Titel",
        "reason": "Grund", "rank": 3, "status": status, "model": "opus", "createdAt": AT
    })
}

/// An exporter for decisions that must fail before anything is exported.
fn no_export(req: &ClipRequest) -> AppResult<()> {
    panic!("exported {} although the decision is refused", req.out.display())
}

#[test]
fn a_decision_the_status_does_not_allow_is_a_conflict_and_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let mut kept = record("h3", "kept");
    kept["clip"] = serde_json::json!("clips/h3.mp4");
    let file = serde_json::json!({
        "version": 2, "records": [record("h1", "suggested"), record("h2", "ignored"), kept], "runs": []
    });
    let content = serde_json::to_string_pretty(&file).unwrap();
    write_file(dir.path(), &content);
    let clip = dir.path().join("highlights").join("clips").join("h3.mp4");
    std::fs::create_dir_all(clip.parent().unwrap()).unwrap();
    std::fs::write(&clip, "kept clip").unwrap();
    let range = titled(1.0, 2.0, "T");
    let approve =
        |id: &str, expected: Status| highlights::approve(dir.path(), ID, 0.0, id, expected, &range, &[], no_export);

    let refused = [
        ("restore h1", highlights::restore(dir.path(), ID, 0.0, "h1", None)),
        ("ignore h2", highlights::ignore(dir.path(), ID, 0.0, "h2")),
        ("ignore h3", highlights::ignore(dir.path(), ID, 0.0, "h3")),
        ("unapprove h1", highlights::unapprove(dir.path(), ID, 0.0, "h1").map(|u| u.record)),
        ("unapprove h2", highlights::unapprove(dir.path(), ID, 0.0, "h2").map(|u| u.record)),
        ("approve h3", approve("h3", Status::Kept)),
        // The app read a status the record no longer has.
        ("approve h1 read as ignored", approve("h1", Status::Ignored)),
        ("approve h2 read as suggested", approve("h2", Status::Suggested)),
        ("approve h3 read as suggested", approve("h3", Status::Suggested)),
    ];
    for (what, result) in refused {
        let err = result.err().unwrap_or_else(|| panic!("{what} was allowed"));
        assert!(matches!(err, AppError::Conflict(_)), "{what}: {err:?}");
    }
    assert_eq!(on_disk(dir.path()), content);
    assert_eq!(std::fs::read_to_string(&clip).unwrap(), "kept clip");
}

#[test]
fn a_record_decided_elsewhere_while_its_clip_exports_is_a_conflict_and_leaves_no_clip() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let id = &added[0].id;

    let result =
        highlights::approve(dir.path(), ID, 0.0, id, Status::Suggested, &titled(90.0, 130.0, "T"), &[], |req| {
            exporter(req)?;
            // Another window ignores it meanwhile.
            highlights::ignore(dir.path(), ID, 0.0, id).map(drop)
        });

    assert!(matches!(result, Err(AppError::Conflict(_))), "{result:?}");
    assert_eq!(listed(dir.path(), id), HighlightRecord { status: Status::Ignored, ..added[0].clone() });
    assert!(!highlights::clip_path(dir.path(), ID, id).exists());
}

#[test]
fn a_record_that_is_gone_is_not_found_and_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let err = highlights::ignore(dir.path(), ID, 0.0, "h1").err().unwrap();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(!highlights::path(dir.path(), ID).exists());

    let added = gathered(dir.path(), &[100.0]);
    let content = on_disk(dir.path());
    let range = titled(1.0, 2.0, "T");
    for result in [
        highlights::ignore(dir.path(), ID, 0.0, "h99"),
        highlights::restore(dir.path(), ID, 0.0, "h99", Some(&range)),
        highlights::unapprove(dir.path(), ID, 0.0, "h99").map(|u| u.record),
        highlights::approve(dir.path(), ID, 0.0, "h99", Status::Suggested, &range, &[], no_export),
        highlights::record_upload(dir.path(), ID, 0.0, "h99", "https://fireshare.example/w/x"),
    ] {
        assert!(matches!(result, Err(AppError::NotFound(_))), "{result:?}");
    }
    assert_eq!(on_disk(dir.path()), content);
    assert_eq!(listed(dir.path(), &added[0].id), added[0]);
}

#[test]
fn decisions_keep_other_records_runs_and_unknown_fields_as_they_were() {
    let dir = tempfile::tempdir().unwrap();
    let mut target = record("h2", "suggested");
    target["laterField"] = serde_json::json!({"from": "a newer build"});
    let file = serde_json::json!({
        "version": 2,
        "records": [record("h1", "kept"), target, record("x-hand", "ignored")],
        "runs": [{"finishedAt": AT, "model": "opus", "suggestions": 3, "pages": 4}],
        "notes": "hand-written"
    });
    write_file(dir.path(), &serde_json::to_string(&file).unwrap());
    // A gather run adds a record after the app read the file and before the decisions.
    let listed_before = highlights::list(dir.path(), ID, 0.0).unwrap();
    let added = gathered(dir.path(), &[2000.0]);
    let on_disk_json = || serde_json::from_str::<serde_json::Value>(&on_disk(dir.path())).unwrap();
    let mut expected = file.clone();
    expected["records"].as_array_mut().unwrap().push(serde_json::to_value(&added[0]).unwrap());
    expected["runs"].as_array_mut().unwrap().push(on_disk_json()["runs"][1].clone());
    let with_h2 = |changes: serde_json::Value| {
        let mut e = expected.clone();
        let h2 = e["records"][1].as_object_mut().unwrap();
        for (k, v) in changes.as_object().unwrap() {
            if v.is_null() {
                h2.remove(k);
            } else {
                h2.insert(k.clone(), v.clone());
            }
        }
        e
    };

    highlights::ignore(dir.path(), ID, 0.0, "h2").unwrap();
    assert_eq!(on_disk_json(), with_h2(serde_json::json!({"status": "ignored"})));

    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        "h2",
        Status::Ignored,
        &titled(99.0, 125.5, "Neu"),
        &["Nico".to_owned()],
        exporter,
    )
    .unwrap();
    let approved = serde_json::json!({"status": "kept", "segments": [{"startS": 99.0, "endS": 125.5}], "title": "Neu", "clip": kept.clip, "people": ["Nico"]});
    assert_eq!(on_disk_json(), with_h2(approved));

    highlights::unapprove(dir.path(), ID, 0.0, "h2").unwrap();
    let unapproved = serde_json::json!({"status": "ignored", "segments": [{"startS": 99.0, "endS": 125.5}], "title": "Neu", "people": ["Nico"]});
    assert_eq!(on_disk_json(), with_h2(unapproved));

    highlights::restore(dir.path(), ID, 0.0, "h2", Some(&titled(100.5, 120.0, "Titel"))).unwrap();
    // Un-approving and restoring keep the people the approval saved.
    assert_eq!(on_disk_json(), with_h2(serde_json::json!({"people": ["Nico"]})));

    highlights::record_upload(dir.path(), ID, 0.0, "h2", "https://fireshare.example/w/h2").unwrap();
    let uploaded = serde_json::json!({"people": ["Nico"], "fireshareUrl": "https://fireshare.example/w/h2"});
    assert_eq!(on_disk_json(), with_h2(uploaded));
    // Deciding never closes or opens a run: the gathered state is as before.
    assert_eq!(highlights::list(dir.path(), ID, 0.0).unwrap().gathered, listed_before.gathered);
}

#[test]
fn a_broken_or_newer_file_is_refused_and_not_rewritten() {
    let newer = serde_json::json!({"version": 99, "records": [record("h1", "suggested")], "runs": []}).to_string();
    let range = titled(1.0, 2.0, "T");
    for content in ["{ not json", &newer] {
        let dir = tempfile::tempdir().unwrap();
        write_file(dir.path(), content);
        for result in [
            highlights::ignore(dir.path(), ID, 0.0, "h1"),
            highlights::restore(dir.path(), ID, 0.0, "h1", None),
            highlights::unapprove(dir.path(), ID, 0.0, "h1").map(|u| u.record),
            highlights::approve(dir.path(), ID, 0.0, "h1", Status::Suggested, &range, &[], no_export),
            highlights::record_upload(dir.path(), ID, 0.0, "h1", "https://fireshare.example/w/x"),
        ] {
            assert!(matches!(result, Err(AppError::Parse(_))), "{result:?}");
        }
        assert_eq!(on_disk(dir.path()), content);
    }
}

#[test]
fn a_file_that_cant_be_read_or_written_is_told_in_plain_words_with_path_and_cause_as_details() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let path = highlights::path(dir.path(), ID);
    let file = path.display().to_string();
    let told = |err: AppError, sentence: &str| {
        assert_eq!(err.to_string(), sentence);
        let details = err.details().unwrap_or_default();
        assert!(details.starts_with(&format!("{file}: ")) && details.len() > file.len() + 2, "{details}");
    };

    // A folder where the file is written first, so that the write fails.
    let no_write = std::path::PathBuf::from(format!("{file}.tmp"));
    std::fs::create_dir(&no_write).unwrap();
    told(highlights::ignore(dir.path(), ID, 0.0, &added[0].id).unwrap_err(), "The highlights file can't be written");

    std::fs::write(&path, "{ not json").unwrap();
    told(highlights::ignore(dir.path(), ID, 0.0, &added[0].id).unwrap_err(), "The highlights file can't be read");

    std::fs::write(&path, r#"{"version": 99, "records": []}"#).unwrap();
    told(
        highlights::list(dir.path(), ID, 0.0).err().unwrap(),
        "The highlights file is from a newer version of SteamReplay",
    );

    // A folder in the file's place, so that reading it fails.
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    told(highlights::list(dir.path(), ID, 0.0).err().unwrap(), "The highlights file can't be read");
}

const LINK: &str = "https://fireshare.example/w/abc123";

#[test]
fn recording_an_upload_sets_the_link_on_a_kept_record_and_changes_nothing_else() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &added[0].id,
        Status::Suggested,
        &titled(98.5, 125.0, "Mein Titel"),
        &["Nico".to_owned()],
        exporter,
    )
    .unwrap();

    let uploaded = highlights::record_upload(dir.path(), ID, 0.0, &added[0].id, LINK).unwrap();

    assert_eq!(uploaded, HighlightRecord { fireshare_url: Some(LINK.into()), ..kept.clone() });
    assert_eq!(listed(dir.path(), &added[0].id), uploaded);
    assert_eq!(clip_text(&uploaded), "98.5..125 Mein Titel");
    assert_eq!(listed(dir.path(), &added[1].id), added[1]);
}

#[test]
fn an_upload_that_finishes_after_un_approve_or_undo_still_records_its_link() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let ignored = highlights::ignore(dir.path(), ID, 0.0, &added[0].id).unwrap();

    let late_on_ignored = highlights::record_upload(dir.path(), ID, 0.0, &added[0].id, LINK).unwrap();
    let late_on_suggested = highlights::record_upload(dir.path(), ID, 0.0, &added[1].id, LINK).unwrap();

    assert_eq!(late_on_ignored, HighlightRecord { fireshare_url: Some(LINK.into()), ..ignored });
    assert_eq!(late_on_suggested, HighlightRecord { fireshare_url: Some(LINK.into()), ..added[1].clone() });
    assert_eq!(listed(dir.path(), &added[0].id), late_on_ignored);
    assert_eq!(listed(dir.path(), &added[1].id), late_on_suggested);
}

#[test]
fn a_second_upload_replaces_the_link() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    highlights::record_upload(dir.path(), ID, 0.0, &added[0].id, LINK).unwrap();

    let again =
        highlights::record_upload(dir.path(), ID, 0.0, &added[0].id, "https://fireshare.example/w/new").unwrap();

    assert_eq!(again.fireshare_url.as_deref(), Some("https://fireshare.example/w/new"));
    assert_eq!(listed(dir.path(), &added[0].id), again);
}

#[test]
fn un_approve_ignore_restore_and_approving_again_keep_the_link() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let (a, b) = (&added[0].id, &added[1].id);
    let range = titled(95.0, 128.0, "T");
    let kept = highlights::approve(dir.path(), ID, 0.0, a, Status::Suggested, &range, &[], exporter).unwrap();
    highlights::record_upload(dir.path(), ID, 0.0, a, LINK).unwrap();
    highlights::record_upload(dir.path(), ID, 0.0, b, LINK).unwrap();

    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, a).unwrap().record;
    let again = highlights::approve(dir.path(), ID, 0.0, a, Status::Ignored, &range, &[], exporter).unwrap();
    let restored = highlights::restore(dir.path(), ID, 0.0, a, None).unwrap();
    let ignored = highlights::ignore(dir.path(), ID, 0.0, b).unwrap();

    for record in [&unapproved, &again, &restored, &ignored] {
        assert_eq!(record.fireshare_url.as_deref(), Some(LINK), "{record:?}");
    }
    assert!(!std::path::Path::new(&kept.clip.unwrap()).exists());
    assert_eq!(listed(dir.path(), a), restored);
    assert_eq!(listed(dir.path(), b), ignored);
}

#[test]
fn re_approving_a_record_with_a_link_keeps_it_until_a_new_upload_replaces_it() {
    const NEW_LINK: &str = "https://fireshare.example/w/new";
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let a = &added[0].id;
    let first = titled(95.0, 128.0, "Erst");
    highlights::approve(dir.path(), ID, 0.0, a, Status::Suggested, &first, &[], exporter).unwrap();
    highlights::record_upload(dir.path(), ID, 0.0, a, LINK).unwrap();
    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, a).unwrap().record;

    let again =
        highlights::approve(dir.path(), ID, 0.0, a, Status::Ignored, &titled(96.0, 130.0, "Neu"), &[], exporter)
            .unwrap();
    let replaced = highlights::record_upload(dir.path(), ID, 0.0, a, NEW_LINK).unwrap();
    let (clip, clip_before_undo) = (again.clip.clone().expect("a clip"), clip_text(&again));
    let undone = highlights::restore(dir.path(), ID, 0.0, a, Some(&first)).unwrap();

    assert_eq!((unapproved.clip, unapproved.fireshare_url.as_deref()), (None, Some(LINK)));
    assert_eq!(again.fireshare_url.as_deref(), Some(LINK));
    assert_eq!(clip_before_undo, "96..130 Neu");
    assert_eq!(replaced, HighlightRecord { fireshare_url: Some(NEW_LINK.into()), ..again });
    assert_eq!((undone.status, undone.clip.as_deref()), (Status::Suggested, None));
    assert_eq!(undone.fireshare_url.as_deref(), Some(NEW_LINK));
    assert!(!std::path::Path::new(&clip).exists());
    assert_eq!(listed(dir.path(), a), undone);
}
