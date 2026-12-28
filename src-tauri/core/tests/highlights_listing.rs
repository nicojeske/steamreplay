//! What the app shows of a recording's highlights, through `highlights::list`.

use steamreplay_core::error::AppError;
use steamreplay_core::highlights::{self, Status, Suggestion};

fn suggestion(start_s: f64) -> Suggestion {
    let value = serde_json::json!({
        "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": "Titel", "reason": "Grund", "rank": 3
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

const ID: &str = "clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";

#[test]
fn a_recording_without_a_file_was_never_gathered() {
    let dir = tempfile::tempdir().unwrap();
    let listing = highlights::list(dir.path(), ID, 0.0).unwrap();
    assert!(listing.records.is_empty());
    assert!(!listing.gathered);
}

#[test]
fn a_finished_run_with_no_suggestions_is_gathered_and_empty() {
    let dir = tempfile::tempdir().unwrap();
    highlights::add_suggestions(dir.path(), ID, 0.0, "opus", AT, &[], true).unwrap();
    let listing = highlights::list(dir.path(), ID, 0.0).unwrap();
    assert!(listing.records.is_empty());
    assert!(listing.gathered);
}

#[test]
fn records_come_in_time_order_with_counts() {
    let dir = tempfile::tempdir().unwrap();
    highlights::add_suggestions(dir.path(), ID, 0.0, "opus", AT, &[suggestion(300.0), suggestion(10.0)], true).unwrap();
    let listing = highlights::list(dir.path(), ID, 0.0).unwrap();
    let starts: Vec<f64> = listing.records.iter().map(|r| r.start_s()).collect();
    assert_eq!(starts, [10.0, 300.0]);
    assert!(listing.records.iter().all(|r| r.status == Status::Suggested));
    assert_eq!((listing.counts.suggested, listing.counts.kept, listing.counts.ignored), (2, 0, 0));
}

#[test]
fn a_corrupt_or_newer_file_is_an_error_and_stays_as_it_is() {
    for content in ["{ not json", r#"{"version": 99, "records": [], "runs": []}"#] {
        let dir = tempfile::tempdir().unwrap();
        let path = highlights::path(dir.path(), ID);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        let err = highlights::list(dir.path(), ID, 0.0).err().unwrap();
        assert!(matches!(err, AppError::Parse(_)), "{err:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
    }
}

#[test]
fn counts_per_recording_leave_out_those_without_a_file() {
    let dir = tempfile::tempdir().unwrap();
    highlights::add_suggestions(dir.path(), ID, 0.0, "opus", AT, &[suggestion(10.0), suggestion(300.0)], true).unwrap();
    let approved = highlights::load(dir.path(), ID, 0.0).unwrap().records[0].id.clone();
    highlights::ignore(dir.path(), ID, 0.0, &approved).unwrap();

    let counts = highlights::counts_of(dir.path(), &[ID.to_owned(), "clip_2".to_owned()]);

    assert_eq!(counts.len(), 1);
    let first = counts[ID];
    assert_eq!((first.suggested, first.kept, first.ignored), (1, 0, 1));
}

#[test]
fn an_unreadable_file_gives_no_counts_and_the_others_still_come() {
    let dir = tempfile::tempdir().unwrap();
    highlights::add_suggestions(dir.path(), ID, 0.0, "opus", AT, &[suggestion(10.0)], true).unwrap();
    std::fs::write(highlights::path(dir.path(), "clip_2"), "not json").unwrap();

    let counts = highlights::counts_of(dir.path(), &["clip_2".to_owned(), ID.to_owned()]);

    assert_eq!(counts.keys().collect::<Vec<_>>(), [ID]);
}
