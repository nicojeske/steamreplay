mod common;

use common::{MAIN_ID, TestEnv};
use serde_json::{Value, json};

const MODEL: &str = "opus-test";

fn suggestion(start_s: f64, end_s: f64) -> Value {
    json!({"startS": start_s, "endS": end_s, "kind": "funny", "title": "Titel", "reason": "Grund", "rank": 3})
}

fn suggest(t: &TestEnv, recording: &str, batch: &[Value]) -> common::Ran {
    t.run_with_stdin(
        &["highlights", "suggest", "--recording", recording, "--model", MODEL],
        &serde_json::to_string(batch).unwrap(),
    )
}

fn file_path(t: &TestEnv, id: &str) -> std::path::PathBuf {
    t.env.data_dir.join("highlights").join(format!("{}.highlights.json", id.replace('/', "__")))
}

#[test]
fn a_valid_batch_adds_suggested_records_visible_on_disk_and_in_list() {
    let t = TestEnv::with_recordings();
    let mut with_quote = suggestion(100.0, 130.5);
    with_quote["quote"] = json!("Das war knapp");
    with_quote["kind"] = json!("fail");
    let out = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0), with_quote]).ok();

    let added = out["added"].as_array().unwrap();
    assert_eq!(added.len(), 2);
    assert_eq!(out["dropped"], json!([]));
    assert_ne!(added[0]["id"], added[1]["id"]);
    assert_eq!(added[0]["status"], "suggested");
    assert_eq!(added[0]["recording"], MAIN_ID);
    assert_eq!(added[0]["model"], MODEL);
    assert_eq!(added[0]["createdAt"], "2026-10-20T12:00:00+02:00");
    assert_eq!((added[0]["startS"].as_f64(), added[0]["endS"].as_f64()), (Some(10.0), Some(40.0)));
    assert_eq!(added[0]["title"], "Titel");
    assert_eq!(added[0]["reason"], "Grund");
    assert_eq!(added[0]["rank"], 3);
    assert_eq!(added[1]["quote"], "Das war knapp");
    assert_eq!(added[1]["kind"], "fail");
    assert_eq!(added[0]["people"], json!([]));

    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap()).unwrap();
    assert_eq!(on_disk["version"], 1);
    assert_eq!(on_disk["records"], json!(added));
    assert_eq!(on_disk["runs"], json!([]));
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["records"], json!(added));
    assert!(!file_path(&t, MAIN_ID).with_extension("json.tmp").exists());
}

#[test]
fn a_later_batch_gets_ids_that_are_new_in_the_file() {
    let t = TestEnv::with_recordings();
    let first = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0)]).ok();
    let second = suggest(&t, MAIN_ID, &[suggestion(200.0, 230.0)]).ok();
    assert_ne!(first["added"][0]["id"], second["added"][0]["id"]);
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["records"].as_array().unwrap().len(), 2);
}

#[test]
fn an_unknown_recording_is_not_found_and_writes_nothing() {
    let t = TestEnv::with_recordings();
    let err = suggest(&t, "custom/bg/bg_1_20200101_000000", &[suggestion(1.0, 2.0)]).err(1);
    assert_eq!(err["kind"], "notFound");
    assert!(!t.env.data_dir.join("highlights").exists());
}
