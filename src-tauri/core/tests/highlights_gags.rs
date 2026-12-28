//! Running gags in the highlights store: creating them with a closing run and the operations
//! the app offers on them.

use steamreplay_core::error::AppError;
use steamreplay_core::highlights::{self, Gag, GagDraft, Status, Suggestion};

const ID: &str = "clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";

fn suggestion(start_s: f64) -> Suggestion {
    let value = serde_json::json!({
        "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": "Titel", "reason": "Grund", "rank": 3
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

fn draft(title: &str, members: &[&str]) -> GagDraft {
    GagDraft {
        title: title.to_owned(),
        reason: "Kehrt wieder".to_owned(),
        members: members.iter().map(|m| (*m).to_owned()).collect(),
    }
}

/// A recording with records h1..h6 (starts 100, 300, ...) and no gags.
fn gathered(dir: &std::path::Path) -> Vec<String> {
    let batch: Vec<Suggestion> = (1..=6).map(|n| suggestion(f64::from(n) * 200.0 - 100.0)).collect();
    highlights::add_suggestions(dir, ID, 0.0, "opus", AT, &batch, false)
        .unwrap()
        .added
        .into_iter()
        .map(|r| r.id)
        .collect()
}

fn create(dir: &std::path::Path, drafts: &[GagDraft]) -> Result<Vec<Gag>, AppError> {
    highlights::add_suggestions_and_gags(dir, ID, 0.0, "opus", AT, &[], drafts, true).map(|s| s.gags)
}

fn on_disk(dir: &std::path::Path) -> String {
    std::fs::read_to_string(highlights::path(dir, ID)).unwrap()
}

fn gags(dir: &std::path::Path) -> Vec<Gag> {
    highlights::list(dir, ID, 0.0).unwrap().gags
}

#[test]
fn creating_gags_stores_them_with_new_ids_and_returns_them() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());

    let made =
        create(dir.path(), &[draft("Claw", &[&ids[0], &ids[2]]), draft("Feed", &[&ids[1], &ids[3], &ids[4]])]).unwrap();

    assert_eq!(made.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(), ["g1", "g2"]);
    assert_eq!(made[0].title, "Claw");
    assert_eq!(made[0].members, [ids[0].clone(), ids[2].clone()]);
    assert_eq!((made[0].model.as_str(), made[0].created_at.as_str()), ("opus", AT));
    assert_eq!(gags(dir.path()), made);
    assert!(highlights::list(dir.path(), ID, 0.0).unwrap().gathered);
}

#[test]
fn a_gag_needs_two_members_that_are_records_and_not_in_another_gag() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]])]).unwrap();
    let before = on_disk(dir.path());

    let one = create(dir.path(), &[draft("Allein", &[&ids[2]])]).unwrap_err();
    assert!(one.to_string().contains("at least 2"), "{one}");
    let unknown = create(dir.path(), &[draft("Fremd", &[&ids[2], "h99"])]).unwrap_err();
    assert!(unknown.to_string().contains("h99"), "{unknown}");
    let taken = create(dir.path(), &[draft("Doppelt", &[&ids[1], &ids[2]])]).unwrap_err();
    assert!(taken.to_string().contains(&format!("{} is already in running gag g1", ids[1])), "{taken}");
    let twice = create(dir.path(), &[draft("A", &[&ids[2], &ids[3]]), draft("B", &[&ids[3], &ids[4]])]).unwrap_err();
    assert!(twice.to_string().contains("already in a running gag"), "{twice}");
    let same = create(dir.path(), &[draft("A", &[&ids[2], &ids[2]])]).unwrap_err();
    assert!(same.to_string().contains("at least 2"), "{same}");

    assert_eq!(on_disk(dir.path()), before);
}

#[test]
fn a_file_with_gags_round_trips_and_one_without_has_no_gags_field() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    assert!(!on_disk(dir.path()).contains("gags"));

    create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]])]).unwrap();
    let with = on_disk(dir.path());
    assert!(with.contains("\"gags\""));
    highlights::ignore(dir.path(), ID, 0.0, &ids[5]).unwrap();
    let value: serde_json::Value = serde_json::from_str(&on_disk(dir.path())).unwrap();
    assert_eq!(value["gags"][0]["id"], "g1");
    assert_eq!(value["gags"][0]["members"], serde_json::json!([ids[0], ids[1]]));
    assert!(value["gags"][0].get("video").is_none() && value["gags"][0].get("fireshareUrl").is_none());
}

#[test]
fn rename_changes_only_the_title() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    let made = create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]])]).unwrap();

    let renamed = highlights::rename_gag(dir.path(), ID, "g1", "Nico vs. Claw").unwrap();

    assert_eq!(renamed, Gag { title: "Nico vs. Claw".to_owned(), ..made[0].clone() });
    assert_eq!(gags(dir.path()), [renamed]);
    assert!(matches!(highlights::rename_gag(dir.path(), ID, "g1", "  "), Err(AppError::Conflict(_))));
    assert!(matches!(highlights::rename_gag(dir.path(), ID, "g7", "x"), Err(AppError::NotFound(_))));
}

#[test]
fn members_can_be_added_and_removed_and_a_record_stays_in_one_gag() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]]), draft("Feed", &[&ids[2], &ids[3]])]).unwrap();

    let added = highlights::add_gag_member(dir.path(), ID, "g1", &ids[4]).unwrap();
    assert_eq!(added.members, [ids[0].as_str(), ids[1].as_str(), ids[4].as_str()]);
    assert!(matches!(highlights::add_gag_member(dir.path(), ID, "g1", &ids[2]), Err(AppError::Conflict(_))));
    assert!(matches!(highlights::add_gag_member(dir.path(), ID, "g1", &ids[4]), Err(AppError::Conflict(_))));
    assert!(matches!(highlights::add_gag_member(dir.path(), ID, "g1", "h99"), Err(AppError::NotFound(_))));

    let removed = highlights::remove_gag_member(dir.path(), ID, "g1", &ids[0]).unwrap();
    assert_eq!(removed.members, [ids[1].as_str(), ids[4].as_str()]);
    // Down to one member the gag stays; the record can join another gag now.
    let one = highlights::remove_gag_member(dir.path(), ID, "g1", &ids[1]).unwrap();
    assert_eq!(one.members, [ids[4].as_str()]);
    assert!(matches!(highlights::remove_gag_member(dir.path(), ID, "g1", &ids[1]), Err(AppError::NotFound(_))));
    highlights::add_gag_member(dir.path(), ID, "g2", &ids[0]).unwrap();
    assert_eq!(gags(dir.path()).len(), 2);
}

#[test]
fn deleting_a_gag_removes_only_the_grouping() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]]), draft("Feed", &[&ids[2], &ids[3]])]).unwrap();
    let records = highlights::list(dir.path(), ID, 0.0).unwrap().records;

    highlights::delete_gag(dir.path(), ID, "g1").unwrap();

    let after = highlights::list(dir.path(), ID, 0.0).unwrap();
    assert_eq!(after.records, records);
    assert_eq!(after.gags.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(), ["g2"]);
    assert!(matches!(highlights::delete_gag(dir.path(), ID, "g1"), Err(AppError::NotFound(_))));
    // The members are free again.
    create(dir.path(), &[draft("Neu", &[&ids[0], &ids[1]])]).unwrap();
}

#[test]
fn a_deleted_gag_comes_back_with_its_id_and_members() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    let made = create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]]), draft("Feed", &[&ids[2], &ids[3]])]).unwrap();
    highlights::delete_gag(dir.path(), ID, "g1").unwrap();

    let back = highlights::restore_gag(dir.path(), ID, &made[0]).unwrap();

    assert_eq!(back, made[0]);
    assert_eq!(gags(dir.path()), made);
    // The id counter is untouched: the next new gag is still g3.
    assert_eq!(create(dir.path(), &[draft("C", &[&ids[4], &ids[5]])]).unwrap()[0].id, "g3");
}

#[test]
fn a_gag_cannot_come_back_over_its_id_or_onto_members_taken_meanwhile() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    let made = create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]])]).unwrap();
    assert!(matches!(highlights::restore_gag(dir.path(), ID, &made[0]), Err(AppError::Conflict(_))));

    highlights::delete_gag(dir.path(), ID, "g1").unwrap();
    create(dir.path(), &[draft("Neu", &[&ids[1], &ids[2]])]).unwrap();
    assert!(matches!(highlights::restore_gag(dir.path(), ID, &made[0]), Err(AppError::Conflict(_))));
    assert_eq!(gags(dir.path()).len(), 1);
}

#[test]
fn a_refused_change_says_the_reason_in_words_for_the_person() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    let made = create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1]])]).unwrap();
    highlights::ignore(dir.path(), ID, 0.0, &ids[2]).unwrap();
    let says = |e: AppError| e.full();

    assert_eq!(says(highlights::ignore(dir.path(), ID, 0.0, &ids[2]).unwrap_err()), "It is ignored now");
    assert_eq!(says(highlights::restore(dir.path(), ID, 0.0, &ids[0], None).unwrap_err()), "It is pending now");
    assert_eq!(says(highlights::ignore(dir.path(), ID, 0.0, "h99").unwrap_err()), "It is not on record any more");
    let no_gag = "The running gag is not on record any more";
    assert_eq!(says(highlights::delete_gag(dir.path(), ID, "g9").unwrap_err()), no_gag);
    assert_eq!(says(highlights::ignore_rest_of_gag(dir.path(), ID, 0.0, "g9").unwrap_err()), no_gag);

    highlights::delete_gag(dir.path(), ID, "g1").unwrap();
    create(dir.path(), &[draft("Neu", &[&ids[1], &ids[3]])]).unwrap();
    let title = &highlights::list(dir.path(), ID, 0.0).unwrap().records[1].title;
    let taken = says(highlights::restore_gag(dir.path(), ID, &made[0]).unwrap_err());
    assert_eq!(taken, format!("“{title}” is in “Neu” now"));
}

#[test]
fn gag_ids_are_never_reused_even_when_the_last_gag_was_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("A", &[&ids[0], &ids[1]]), draft("B", &[&ids[2], &ids[3]])]).unwrap();
    highlights::delete_gag(dir.path(), ID, "g2").unwrap();
    highlights::delete_gag(dir.path(), ID, "g1").unwrap();

    let made = create(dir.path(), &[draft("C", &[&ids[0], &ids[1]])]).unwrap();

    assert_eq!(made[0].id, "g3");
}

#[test]
fn ignoring_the_rest_ignores_only_pending_members_in_one_write() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("Claw", &[&ids[0], &ids[1], &ids[2], &ids[3]])]).unwrap();
    highlights::ignore(dir.path(), ID, 0.0, &ids[1]).unwrap();
    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &ids[2],
        Status::Suggested,
        &highlights::TitledSegments {
            segments: vec![highlights::Segment { start_s: 500.0, end_s: 520.0 }],
            title: "t".into(),
        },
        &[],
        |req| std::fs::write(req.out, "clip").map_err(|e| AppError::io("clip", e)),
    )
    .unwrap();
    let status =
        |id: &str| highlights::list(dir.path(), ID, 0.0).unwrap().records.into_iter().find(|r| r.id == id).unwrap();

    let changed = highlights::ignore_rest_of_gag(dir.path(), ID, 0.0, "g1").unwrap();

    assert_eq!(changed.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), [ids[0].as_str(), ids[3].as_str()]);
    assert_eq!(status(&ids[0]).status, Status::Ignored);
    assert_eq!(status(&ids[3]).status, Status::Ignored);
    assert_eq!(status(&ids[1]).status, Status::Ignored);
    assert_eq!(status(&ids[2]), kept);
    assert_eq!(status(&ids[4]).status, Status::Suggested);
    assert!(highlights::ignore_rest_of_gag(dir.path(), ID, 0.0, "g1").unwrap().is_empty());
}

#[test]
fn a_person_starts_a_gag_with_one_member_named_like_it() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());

    let gag = highlights::start_gag(dir.path(), ID, &ids[2], AT).unwrap();

    assert_eq!((gag.id.as_str(), gag.title.as_str(), gag.reason.as_str()), ("g1", "Titel", ""));
    assert_eq!((&gag.members, gag.model.as_str(), gag.created_at.as_str()), (&vec![ids[2].clone()], "person", AT));
    assert_eq!(gags(dir.path()), std::slice::from_ref(&gag));

    let two = highlights::add_gag_member(dir.path(), ID, "g1", &ids[0]).unwrap();
    assert_eq!(two.members, [ids[2].as_str(), ids[0].as_str()]);
    highlights::delete_gag(dir.path(), ID, "g1").unwrap();
    assert_eq!(highlights::restore_gag(dir.path(), ID, &two).unwrap(), two);
}

#[test]
fn a_started_gag_never_gets_an_id_that_was_used_before() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("A", &[&ids[0], &ids[1]])]).unwrap();
    assert_eq!(highlights::start_gag(dir.path(), ID, &ids[2], AT).unwrap().id, "g2");
    highlights::delete_gag(dir.path(), ID, "g2").unwrap();
    highlights::delete_gag(dir.path(), ID, "g1").unwrap();

    assert_eq!(highlights::start_gag(dir.path(), ID, &ids[2], AT).unwrap().id, "g3");
    // A gather run goes on from there.
    assert_eq!(create(dir.path(), &[draft("B", &[&ids[0], &ids[1]])]).unwrap()[0].id, "g4");
}

#[test]
fn a_record_that_is_in_a_gag_or_unknown_starts_none() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("A", &[&ids[0], &ids[1]])]).unwrap();
    let before = on_disk(dir.path());

    assert!(matches!(highlights::start_gag(dir.path(), ID, &ids[1], AT), Err(AppError::Conflict(_))));
    assert!(matches!(highlights::start_gag(dir.path(), ID, "h99", AT), Err(AppError::NotFound(_))));
    assert!(matches!(highlights::start_gag(dir.path(), "clip_2", "h1", AT), Err(AppError::NotFound(_))));

    assert_eq!(on_disk(dir.path()), before);
}

#[test]
fn starting_a_gag_leaves_unknown_fields_and_everything_else_as_they_are() {
    let dir = tempfile::tempdir().unwrap();
    let ids = gathered(dir.path());
    create(dir.path(), &[draft("A", &[&ids[0], &ids[1]])]).unwrap();
    let mut before: serde_json::Value = serde_json::from_str(&on_disk(dir.path())).unwrap();
    before["later"] = serde_json::json!({ "x": 1.50 });
    before["records"][3]["mood"] = "neu".into();
    before["gags"][0]["colour"] = "red".into();
    std::fs::write(highlights::path(dir.path(), ID), before.to_string()).unwrap();

    highlights::start_gag(dir.path(), ID, &ids[3], AT).unwrap();

    let mut after: serde_json::Value = serde_json::from_str(&on_disk(dir.path())).unwrap();
    assert_eq!(after["gags"].as_array_mut().unwrap().pop().unwrap()["members"], serde_json::json!([ids[3]]));
    assert_eq!(after["gagsMade"], 2);
    after["gagsMade"] = 1.into();
    assert_eq!(after, before);
}
