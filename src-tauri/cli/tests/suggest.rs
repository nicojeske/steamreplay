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

#[test]
fn the_range_may_reach_the_end_of_the_recording_but_not_pass_it() {
    let t = TestEnv::with_recordings();
    // The Steam clip is 6 s long.
    suggest(&t, common::CLIP_ID, &[suggestion(0.0, 6.0)]).ok();
    let err = suggest(&t, common::CLIP_ID, &[suggestion(3.0, 6.5)]).err(2);
    assert_eq!(err["kind"], "usage");
}

#[test]
fn a_bad_item_rejects_the_whole_batch_naming_the_item_and_writes_nothing() {
    let bad = |field: &str, value: Value| {
        let mut s = suggestion(100.0, 130.0);
        s[field] = value;
        s
    };
    let mut no_title = suggestion(100.0, 130.0);
    no_title.as_object_mut().unwrap().remove("title");
    let cases = [
        ("kind", bad("kind", json!("scary"))),
        ("rank", bad("rank", json!(0))),
        ("rank", bad("rank", json!(6))),
        ("rank", bad("rank", json!(-1))),
        ("rank", bad("rank", json!(300))),
        ("title", bad("title", json!(""))),
        ("title", bad("title", json!("  "))),
        ("reason", bad("reason", json!(""))),
        ("endS", bad("endS", json!(100.0))),
        ("endS", bad("endS", json!(90.0))),
        ("startS", bad("startS", json!(-1.0))),
        ("endS", bad("endS", json!(1.0e6))),
        ("title", no_title),
        ("startS", bad("startS", json!("100"))),
    ];
    for (field, item) in cases {
        let t = TestEnv::with_recordings();
        // The bad item comes second: the valid first one must not be written either.
        let err = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0), item.clone()]).err(2);
        assert_eq!(err["kind"], "usage", "{item}");
        let message = err["message"].as_str().unwrap();
        assert!(message.contains("suggestions[1]"), "{message}");
        assert!(message.contains(field), "{field} not named: {message}");
        assert!(!t.env.data_dir.join("highlights").exists(), "{item}");
    }
}

#[test]
fn input_that_is_not_a_list_of_objects_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    for input in ["{ not json", r#"{"startS": 1}"#, "[1, 2]", "null"] {
        let args = ["highlights", "suggest", "--recording", MAIN_ID, "--model", MODEL];
        assert_eq!(t.run_with_stdin(&args, input).err(2)["kind"], "usage", "{input}");
    }
    assert!(!t.env.data_dir.join("highlights").exists());
}

#[test]
fn an_empty_model_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    let args = ["highlights", "suggest", "--recording", MAIN_ID, "--model", " "];
    let err = t.run_with_stdin(&args, &json!([suggestion(1.0, 2.0)]).to_string()).err(2);
    assert_eq!(err["kind"], "usage");
}

#[test]
fn empty_stdin_or_an_empty_list_is_an_error() {
    let t = TestEnv::with_recordings();
    for input in ["", "  \n", "[]"] {
        let args = ["highlights", "suggest", "--recording", MAIN_ID, "--model", MODEL];
        assert_eq!(t.run_with_stdin(&args, input).err(2)["kind"], "usage", "{input:?}");
    }
    assert!(!t.env.data_dir.join("highlights").exists());
}
