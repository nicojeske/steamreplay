//! A person's decisions on a recording's records, through `highlights::ignore` and `restore`.

use steamreplay_core::error::AppError;
use steamreplay_core::highlights::{self, Record, Status, Suggestion};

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
fn gathered(dir: &std::path::Path, starts: &[f64]) -> Vec<Record> {
    let batch: Vec<Suggestion> = starts.iter().map(|&s| suggestion(s)).collect();
    highlights::add_suggestions(dir, ID, "opus", AT, &batch, true).unwrap().added
}

fn on_disk(dir: &std::path::Path) -> String {
    std::fs::read_to_string(highlights::path(dir, ID)).unwrap()
}

fn listed(dir: &std::path::Path, id: &str) -> Record {
    highlights::list(dir, ID).unwrap().records.into_iter().find(|r| r.id == id).unwrap()
}

#[test]
fn ignoring_a_suggestion_keeps_every_field_but_its_status() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0]);
    let before = added[0].clone();

    let ignored = highlights::ignore(dir.path(), ID, &before.id).unwrap();

    assert_eq!(ignored.status, Status::Ignored);
    assert_eq!(ignored, Record { status: Status::Ignored, ..before.clone() });
    assert_eq!(listed(dir.path(), &before.id), ignored);
}

#[test]
fn restoring_an_ignored_suggestion_returns_the_file_to_what_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let added = gathered(dir.path(), &[100.0, 300.0]);
    let before = on_disk(dir.path());

    highlights::ignore(dir.path(), ID, &added[1].id).unwrap();
    let restored = highlights::restore(dir.path(), ID, &added[1].id).unwrap();

    assert_eq!(restored, added[1]);
    assert_eq!(restored.status, Status::Suggested);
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
        "id": id, "recording": ID, "startS": 100.50, "endS": 120.0, "kind": "hype", "title": "Titel",
        "reason": "Grund", "rank": 3, "status": status, "model": "opus", "createdAt": AT
    })
}

#[test]
fn a_decision_the_status_does_not_allow_is_a_conflict_and_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let mut kept = record("h3", "kept");
    kept["clip"] = serde_json::json!("clips/h3.mp4");
    let file = serde_json::json!({
        "version": 1, "records": [record("h1", "suggested"), record("h2", "ignored"), kept], "runs": []
    });
    let content = serde_json::to_string_pretty(&file).unwrap();
    write_file(dir.path(), &content);

    let refused = [
        ("restore h1", highlights::restore(dir.path(), ID, "h1")),
        ("ignore h2", highlights::ignore(dir.path(), ID, "h2")),
        ("ignore h3", highlights::ignore(dir.path(), ID, "h3")),
        ("restore h3", highlights::restore(dir.path(), ID, "h3")),
    ];
    for (what, result) in refused {
        let err = result.err().unwrap_or_else(|| panic!("{what} was allowed"));
        assert!(matches!(err, AppError::Conflict(_)), "{what}: {err:?}");
    }
    assert_eq!(on_disk(dir.path()), content);
}

#[test]
fn a_record_that_is_gone_is_not_found_and_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let err = highlights::ignore(dir.path(), ID, "h1").err().unwrap();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(!highlights::path(dir.path(), ID).exists());

    let added = gathered(dir.path(), &[100.0]);
    let content = on_disk(dir.path());
    for result in [highlights::ignore(dir.path(), ID, "h99"), highlights::restore(dir.path(), ID, "h99")] {
        assert!(matches!(result, Err(AppError::NotFound(_))), "{result:?}");
    }
    assert_eq!(on_disk(dir.path()), content);
    assert_eq!(listed(dir.path(), &added[0].id), added[0]);
}

#[test]
fn a_decision_keeps_other_records_runs_and_unknown_fields_as_they_were() {
    let dir = tempfile::tempdir().unwrap();
    let mut target = record("h2", "suggested");
    target["laterField"] = serde_json::json!({"from": "a newer build"});
    let file = serde_json::json!({
        "version": 1,
        "records": [record("h1", "kept"), target, record("x-hand", "ignored")],
        "runs": [{"finishedAt": AT, "model": "opus", "suggestions": 3, "pages": 4}],
        "notes": "hand-written"
    });
    write_file(dir.path(), &serde_json::to_string(&file).unwrap());
    // A gather run adds a record after the app read the file and before the decision.
    let listed_before = highlights::list(dir.path(), ID).unwrap();
    let added = gathered(dir.path(), &[2000.0]);

    highlights::ignore(dir.path(), ID, "h2").unwrap();

    let after: serde_json::Value = serde_json::from_str(&on_disk(dir.path())).unwrap();
    let mut expected = file.clone();
    expected["records"][1]["status"] = serde_json::json!("ignored");
    expected["records"].as_array_mut().unwrap().push(serde_json::to_value(&added[0]).unwrap());
    expected["runs"].as_array_mut().unwrap().push(after["runs"][1].clone());
    assert_eq!(after, expected);
    // Deciding never closes or opens a run: the gathered state is as before.
    assert_eq!(highlights::list(dir.path(), ID).unwrap().gathered, listed_before.gathered);
}

#[test]
fn a_broken_or_newer_file_is_refused_and_not_rewritten() {
    let newer = serde_json::json!({"version": 2, "records": [record("h1", "suggested")], "runs": []}).to_string();
    for content in ["{ not json", &newer] {
        let dir = tempfile::tempdir().unwrap();
        write_file(dir.path(), content);
        for result in [highlights::ignore(dir.path(), ID, "h1"), highlights::restore(dir.path(), ID, "h1")] {
            assert!(matches!(result, Err(AppError::Parse(_))), "{result:?}");
        }
        assert_eq!(on_disk(dir.path()), content);
    }
}
