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

    // The reply names each stored record without echoing the text the caller just sent.
    let added = out["added"].as_array().unwrap();
    assert_eq!(added.len(), 2);
    assert_eq!(out["dropped"], json!([]));
    assert_ne!(added[0]["id"], added[1]["id"]);
    assert_eq!(
        added[1],
        json!({"id": added[1]["id"], "segments": [{"startS": 100.0, "endS": 130.5}], "kind": "fail", "rank": 3})
    );
    assert!(out.get("run").is_none() && out.get("runAdded").is_none());

    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap()).unwrap();
    assert_eq!(on_disk["version"], 3);
    assert_eq!(on_disk["runs"], json!([]));
    let records = on_disk["records"].as_array().unwrap();
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["id"], added[0]["id"]);
    assert_eq!(records[0]["status"], "suggested");
    assert_eq!(records[0]["recording"], MAIN_ID);
    assert_eq!(records[0]["model"], MODEL);
    assert_eq!(records[0]["createdAt"], "2026-10-20T12:00:00+02:00");
    assert_eq!(records[0]["segments"], json!([{"startS": 10.0, "endS": 40.0}]));
    assert!(records[0].get("startS").is_none() && records[0].get("endS").is_none());
    assert_eq!(records[0]["title"], "Titel");
    assert_eq!(records[0]["reason"], "Grund");
    assert_eq!(records[0]["rank"], 3);
    assert_eq!(records[1]["quote"], "Das war knapp");
    assert_eq!(records[1]["kind"], "fail");
    assert_eq!(records[0]["people"], json!([]));
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["records"], on_disk["records"]);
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
    let err = suggest(&t, common::CLIP_ID, &[suggestion(3.0, 6.5)]).err(1);
    assert_eq!(err["kind"], "invalid");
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
        ("startS", bad("startS", json!(true))),
    ];
    for (field, item) in cases {
        let t = TestEnv::with_recordings();
        // The bad item comes second: the valid first one must not be written either.
        let err = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0), item.clone()]).err(1);
        assert_eq!(err["kind"], "invalid", "{item}");
        let message = err["message"].as_str().unwrap();
        assert!(message.contains("suggestions[1]"), "{message}");
        assert!(message.contains(field), "{field} not named: {message}");
        assert!(!t.env.data_dir.join("highlights").exists(), "{item}");
    }
}

#[test]
fn input_that_is_not_a_list_of_objects_is_an_invalid_error() {
    let t = TestEnv::with_recordings();
    for input in ["{ not json", r#"{"startS": 1}"#, "[1, 2]", "null"] {
        let args = ["highlights", "suggest", "--recording", MAIN_ID, "--model", MODEL];
        assert_eq!(t.run_with_stdin(&args, input).err(1)["kind"], "invalid", "{input}");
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
        assert_eq!(t.run_with_stdin(&args, input).err(1)["kind"], "invalid", "{input:?}");
    }
    assert!(!t.env.data_dir.join("highlights").exists());
}

// ---- Overlap ----

fn write_file(t: &TestEnv, content: &str) -> std::path::PathBuf {
    let path = file_path(t, MAIN_ID);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, content).unwrap();
    path
}

fn existing(id: &str, start_s: f64, end_s: f64, status: &str) -> Value {
    json!({
        "id": id, "recording": MAIN_ID, "segments": [{"startS": start_s, "endS": end_s}], "kind": "funny",
        "title": "Alt", "reason": "Grund", "rank": 3, "status": status, "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    })
}

fn file_with(records: &[Value]) -> String {
    json!({"version": 3, "records": records, "runs": []}).to_string()
}

fn count_added(out: &Value) -> usize {
    out["added"].as_array().unwrap().len()
}

#[test]
fn more_than_half_overlap_with_a_record_of_any_status_drops_the_suggestion() {
    for status in ["suggested", "kept", "ignored"] {
        let t = TestEnv::with_recordings();
        write_file(&t, &file_with(&[existing("h7", 100.0, 140.0, status)]));
        let batch = [suggestion(110.0, 150.0), suggestion(300.0, 330.0)];
        let out = suggest(&t, MAIN_ID, &batch).ok();
        assert_eq!(count_added(&out), 1, "{status}");
        assert_eq!(out["added"][0]["segments"], json!([{"startS": 300.0, "endS": 330.0}]));
        assert_eq!(
            out["dropped"],
            json!([{"index": 0, "segments": [{"startS": 110.0, "endS": 150.0}], "overlaps": {"record": "h7"}}]),
            "{status}"
        );
    }
}

#[test]
fn overlap_is_measured_against_the_shorter_range() {
    let t = TestEnv::with_recordings();
    write_file(&t, &file_with(&[existing("h1", 100.0, 110.0, "kept"), existing("h2", 500.0, 600.0, "ignored")]));
    // A long suggestion that swallows a short record, and a short one inside a long record.
    let out = suggest(&t, MAIN_ID, &[suggestion(90.0, 200.0), suggestion(540.0, 560.0)]).ok();
    assert_eq!(count_added(&out), 0);
    assert_eq!(out["dropped"][0]["overlaps"], json!({"record": "h1"}));
    assert_eq!(out["dropped"][1]["overlaps"], json!({"record": "h2"}));
}

#[test]
fn exactly_half_overlap_is_kept_and_a_little_more_is_not() {
    // The shorter range is 20 s: 10 s inside the record is exactly half, 11 s is more.
    let records = file_with(&[existing("h1", 0.0, 100.0, "suggested")]);
    let t = TestEnv::with_recordings();
    write_file(&t, &records);
    let out = suggest(&t, MAIN_ID, &[suggestion(90.0, 110.0)]).ok();
    assert_eq!((count_added(&out), out["dropped"].as_array().unwrap().len()), (1, 0));

    let t = TestEnv::with_recordings();
    write_file(&t, &records);
    let out = suggest(&t, MAIN_ID, &[suggestion(89.0, 109.0)]).ok();
    assert_eq!(count_added(&out), 0);
    assert_eq!(out["dropped"][0]["overlaps"], json!({"record": "h1"}));
}

#[test]
fn ranges_that_only_touch_do_not_overlap() {
    let t = TestEnv::with_recordings();
    write_file(&t, &file_with(&[existing("h1", 100.0, 140.0, "kept")]));
    let out = suggest(&t, MAIN_ID, &[suggestion(140.0, 170.0), suggestion(60.0, 100.0)]).ok();
    assert_eq!(count_added(&out), 2);
}

#[test]
fn overlap_inside_the_batch_drops_the_later_item_and_names_the_batch_index() {
    let t = TestEnv::with_recordings();
    let batch = [
        suggestion(0.0, 40.0),  // 0: accepted
        suggestion(10.0, 50.0), // 1: 30 s of 40 inside item 0, dropped
        suggestion(41.0, 50.0), // 2: overlaps only the dropped item 1, so accepted
        suggestion(42.0, 49.0), // 3: inside accepted item 2, dropped
    ];
    let out = suggest(&t, MAIN_ID, &batch).ok();
    let starts: Vec<f64> =
        out["added"].as_array().unwrap().iter().map(|r| r["segments"][0]["startS"].as_f64().unwrap()).collect();
    assert_eq!(starts, [0.0, 41.0]);
    assert_eq!(
        out["dropped"][0],
        json!({"index": 1, "segments": [{"startS": 10.0, "endS": 50.0}], "overlaps": {"batchIndex": 0}})
    );
    assert_eq!(
        out["dropped"][1],
        json!({"index": 3, "segments": [{"startS": 42.0, "endS": 49.0}], "overlaps": {"batchIndex": 2}})
    );
}

#[test]
fn exactly_half_overlap_inside_the_batch_is_kept() {
    let t = TestEnv::with_recordings();
    let out = suggest(&t, MAIN_ID, &[suggestion(0.0, 40.0), suggestion(30.0, 50.0)]).ok();
    assert_eq!(count_added(&out), 2);
}

// ---- Existing data and ids ----

#[test]
fn existing_records_and_runs_come_out_byte_for_byte_untouched() {
    let t = TestEnv::with_recordings();
    // Hand-written and not what serde would print: an integer time, an exponent, a float that
    // doesn't round trip as written, escapes, an unknown field, odd spacing.
    let first = r#"{"id":"h1","recording":"custom/bg/bg_1445790_20261015_210120","segments":[{"startS":10,"endS":1.5e2}],"kind":"funny","title":"Käse \"Rolle\"","reason":"Grund","rank":3,"status":"kept","model":"opus","createdAt":"2026-10-16T10:00:00+02:00","clip":"clips/a.mp4","future":{"a":[1,2.50,null]}}"#;
    let second = r#"{ "id" : "h2", "recording": "custom/bg/bg_1445790_20261015_210120", "segments": [{"startS": 300.1000000000000001, "endS": 320.0}],
        "kind": "story", "title": "T", "reason": "R", "rank": 5, "status": "ignored", "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00", "people": [] }"#;
    let run = r#"{"finishedAt":"2026-10-16T10:05:00+02:00",  "model":"opus","suggestions":2,"note":"x"}"#;
    write_file(&t, &format!(r#"{{"version":3,"records":[{first},{second}],"runs":[{run}]}}"#));

    let out = suggest(&t, MAIN_ID, &[suggestion(1000.0, 1030.0)]).ok();
    assert_eq!(out["added"][0]["id"], "h3");

    let after = std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap();
    for original in [first, second, run] {
        assert!(after.contains(original), "changed: {original}\nin: {after}");
    }
    // The old records still come first, in order.
    assert!(after.find(first).unwrap() < after.find(second).unwrap());
    assert!(after.find(second).unwrap() < after.find("\"h3\"").unwrap());
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["records"].as_array().unwrap().len(), 3);
    assert_eq!(listed["runs"].as_array().unwrap().len(), 1);
}

#[test]
fn ids_continue_after_the_highest_number_ignoring_other_ids_and_leave_no_counter_behind() {
    let t = TestEnv::with_recordings();
    write_file(&t, &file_with(&[existing("h5", 0.0, 10.0, "kept"), existing("custom", 20.0, 30.0, "kept")]));
    let out = suggest(&t, MAIN_ID, &[suggestion(100.0, 130.0), suggestion(200.0, 230.0)]).ok();
    assert_eq!((out["added"][0]["id"].as_str(), out["added"][1]["id"].as_str()), (Some("h6"), Some("h7")));
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap()).unwrap();
    assert!(on_disk.get("nextId").is_none(), "{on_disk}");
}

#[test]
fn unknown_top_level_fields_survive_a_write() {
    let t = TestEnv::with_recordings();
    write_file(&t, r#"{"version":3,"records":[],"runs":[],"future":{"a":[1,2.50]}}"#);
    let out = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0)]).to_string()).ok();
    assert_eq!(out["added"][0]["id"], "h1");
    let after = std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap();
    assert!(after.contains(r#""future": {"a":[1,2.50]}"#), "{after}");
    let on_disk: Value = serde_json::from_str(&after).unwrap();
    assert_eq!(on_disk["version"], 3);
    assert_eq!(on_disk["records"].as_array().unwrap().len(), 1);
}

#[test]
fn a_corrupt_or_newer_file_is_a_parse_error_and_stays_unchanged() {
    for content in [
        "{ not json",
        "",
        r#"{"version": 99, "records": [], "runs": []}"#,
        r#"{"version": 1, "records": [{"id": "h1"}], "runs": []}"#,
        r#"{"version": 1}"#,
    ] {
        let t = TestEnv::with_recordings();
        let path = write_file(&t, content);
        let err = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0)]).err(1);
        assert_eq!(err["kind"], "parse", "{content}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
        assert!(!path.with_extension("json.tmp").exists());
    }
}

#[test]
fn a_batch_that_adds_nothing_leaves_the_file_as_it_was() {
    let t = TestEnv::with_recordings();
    let content = format!("{}\n", file_with(&[existing("h1", 100.0, 140.0, "kept")]));
    let path = write_file(&t, &content);
    let out = suggest(&t, MAIN_ID, &[suggestion(100.0, 140.0)]).ok();
    assert_eq!(count_added(&out), 0);
    assert_eq!(std::fs::read_to_string(path).unwrap(), content);
}

// ---- Closing a gather run ----

fn suggest_done(t: &TestEnv, recording: &str, batch: &str) -> common::Ran {
    t.run_with_stdin(&["highlights", "suggest", "--recording", recording, "--model", MODEL, "--done"], batch)
}

fn at(t: &mut TestEnv, time: &str) {
    t.env.now = chrono::DateTime::parse_from_rfc3339(time).unwrap();
}

fn recording_item(t: &TestEnv, id: &str) -> Value {
    let listed = t.run(&["recordings"]).ok();
    listed.as_array().unwrap().iter().find(|r| r["id"] == id).unwrap().clone()
}

fn runs_on_disk(t: &TestEnv, id: &str) -> Value {
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(t, id)).unwrap()).unwrap();
    on_disk["runs"].clone()
}

#[test]
fn done_with_a_batch_appends_a_run_whose_count_includes_the_batch() {
    let t = TestEnv::with_recordings();
    let out = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0), suggestion(100.0, 130.0)]).to_string()).ok();
    assert_eq!(count_added(&out), 2);
    assert_eq!(out["run"], json!({"finishedAt": "2026-10-20T12:00:00+02:00", "model": MODEL, "suggestions": 2}));
    assert_eq!(runs_on_disk(&t, MAIN_ID), json!([out["run"]]));
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["runs"], json!([out["run"]]));
}

#[test]
fn done_with_empty_stdin_or_an_empty_list_appends_a_zero_run_and_the_recording_is_gathered() {
    for input in ["", "  \n", "[]"] {
        let t = TestEnv::with_recordings();
        let out = suggest_done(&t, MAIN_ID, input).ok();
        assert_eq!(count_added(&out), 0, "{input:?}");
        assert_eq!(out["run"]["suggestions"], 0, "{input:?}");
        assert_eq!(runs_on_disk(&t, MAIN_ID), json!([out["run"]]), "{input:?}");
        let item = recording_item(&t, MAIN_ID);
        assert_eq!(item["gathered"], true, "{input:?}");
        assert_eq!(item["lastRunAt"], "2026-10-20T12:00:00+02:00", "{input:?}");
    }
}

#[test]
fn a_second_run_counts_only_the_records_added_since_the_first_run() {
    let mut t = TestEnv::with_recordings();
    let first = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0), suggestion(100.0, 130.0)]).to_string()).ok();
    assert_eq!(first["run"]["suggestions"], 2);

    at(&mut t, "2026-10-20T13:00:00+02:00");
    let second = suggest(&t, MAIN_ID, &[suggestion(200.0, 230.0)]).ok();
    assert!(second.get("run").is_none(), "{second}");
    let second_done = suggest_done(&t, MAIN_ID, &json!([suggestion(300.0, 330.0)]).to_string()).ok();
    assert_eq!(
        second_done["run"],
        json!({"finishedAt": "2026-10-20T13:00:00+02:00", "model": MODEL, "suggestions": 2})
    );

    at(&mut t, "2026-10-20T14:00:00+02:00");
    let third = suggest_done(&t, MAIN_ID, "[]").ok();
    assert_eq!(third["run"], json!({"finishedAt": "2026-10-20T14:00:00+02:00", "model": MODEL, "suggestions": 0}));

    assert_eq!(runs_on_disk(&t, MAIN_ID), json!([first["run"], second_done["run"], third["run"]]));
    assert_eq!(recording_item(&t, MAIN_ID)["lastRunAt"], "2026-10-20T14:00:00+02:00");
}

#[test]
fn done_reports_the_runs_records_by_kind_across_its_batches_but_not_earlier_runs() {
    let mut t = TestEnv::with_recordings();
    let first = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0)]).to_string()).ok();
    assert_eq!(first["runAdded"], json!({"funny": 1, "hype": 0, "fail": 0, "story": 0, "other": 0}));

    at(&mut t, "2026-10-20T13:00:00+02:00");
    let mut fail = suggestion(200.0, 230.0);
    fail["kind"] = json!("fail");
    suggest(&t, MAIN_ID, &[fail, suggestion(300.0, 330.0)]).ok();
    let mut story = suggestion(400.0, 430.0);
    story["kind"] = json!("story");
    // The second item is dropped and counts for nothing.
    let done = suggest_done(&t, MAIN_ID, &json!([story, suggestion(405.0, 430.0)]).to_string()).ok();
    assert_eq!(done["run"]["suggestions"], 3);
    assert_eq!(done["runAdded"], json!({"funny": 1, "hype": 0, "fail": 1, "story": 1, "other": 0}));
    // The by-kind counts are only in the reply; the stored run keeps its format.
    assert_eq!(runs_on_disk(&t, MAIN_ID)[1], done["run"]);
}

#[test]
fn a_batch_in_the_same_second_as_the_previous_run_still_counts_for_the_next_run() {
    let mut t = TestEnv::with_recordings();
    at(&mut t, "2026-10-20T12:00:00.250+02:00");
    let first = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0)]).to_string()).ok();
    assert_eq!(first["run"]["suggestions"], 1);
    assert_eq!(first["run"]["finishedAt"], "2026-10-20T12:00:00.250+02:00");

    at(&mut t, "2026-10-20T12:00:00.750+02:00");
    suggest(&t, MAIN_ID, &[suggestion(100.0, 130.0)]).ok();
    at(&mut t, "2026-10-20T12:00:00.900+02:00");
    let second = suggest_done(&t, MAIN_ID, "[]").ok();
    assert_eq!(second["run"]["suggestions"], 1);
}

#[test]
fn suggestions_without_done_leave_runs_unchanged_and_the_recording_ungathered() {
    let t = TestEnv::with_recordings();
    let out = suggest(&t, MAIN_ID, &[suggestion(10.0, 40.0)]).ok();
    assert!(out.get("run").is_none(), "{out}");
    assert_eq!(runs_on_disk(&t, MAIN_ID), json!([]));
    let item = recording_item(&t, MAIN_ID);
    assert_eq!(item["gathered"], false);
    assert!(item.get("lastRunAt").is_none_or(Value::is_null));
}

#[test]
fn closing_a_run_writes_the_existing_run_back_byte_for_byte_and_appends_the_new_one_as_text() {
    let t = TestEnv::with_recordings();
    let old_run = r#"{"finishedAt":"2026-10-16T10:05:00+02:00",  "model":"opus","suggestions":1,"note":"x"}"#;
    let old_record = existing("h1", 500.0, 530.0, "kept").to_string();
    write_file(&t, &format!(r#"{{"version":3,"records":[{old_record}],"runs":[{old_run}]}}"#));
    let out = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0)]).to_string()).ok();
    // Only this batch counts: the old record was made before the old run finished.
    assert_eq!(out["run"]["suggestions"], 1);

    let after = std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap();
    assert!(after.contains(old_record.as_str()), "{after}");
    assert!(after.contains(old_run), "{after}");
    let new_run = out["run"].to_string();
    assert!(after.find(old_run).unwrap() < after.find(&new_run).unwrap(), "{after}");
    assert_eq!(runs_on_disk(&t, MAIN_ID).as_array().unwrap().len(), 2);
}

#[test]
fn a_rejected_batch_with_done_writes_nothing_and_closes_no_run() {
    let t = TestEnv::with_recordings();
    let mut bad = suggestion(100.0, 130.0);
    bad["rank"] = json!(9);
    let err = suggest_done(&t, MAIN_ID, &json!([suggestion(10.0, 40.0), bad]).to_string()).err(1);
    assert_eq!(err["kind"], "invalid");
    assert!(!t.env.data_dir.join("highlights").exists());
    assert_eq!(recording_item(&t, MAIN_ID)["gathered"], false);
}

// ---- Segments ----

fn segmented(segments: Value) -> Value {
    json!({"segments": segments, "kind": "funny", "title": "Feed", "reason": "Setup und Pointe", "rank": 4})
}

#[test]
fn a_suggestion_with_segments_is_stored_and_echoed_with_them() {
    let t = TestEnv::with_recordings();
    let two = segmented(json!([{"startS": "11:28", "endS": "11:58"}, {"startS": "12:17", "endS": 770}]));
    let out = suggest(&t, MAIN_ID, &[two, suggestion(10.0, 40.0)]).ok();
    assert_eq!(count_added(&out), 2);
    let segments = json!([{"startS": 688.0, "endS": 718.0}, {"startS": 737.0, "endS": 770.0}]);
    assert_eq!(out["added"][0]["segments"], segments);
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["records"][1]["segments"], segments);
}

#[test]
fn a_suggestion_breaking_a_segment_limit_rejects_the_batch_naming_the_limit() {
    let cases = [
        ("at most 3 segments", json!([[0, 10], [20, 30], [40, 50], [60, 70]])),
        ("180 s", json!([[0, 10], [100, 181]])),
        ("time order", json!([[100, 110], [0, 10]])),
        ("overlap", json!([[0, 20], [10, 30]])),
        ("touch", json!([[0, 20], [20, 30]])),
        ("past the end", json!([[0, 10], [3600, 4000]])),
    ];
    for (limit, ranges) in cases {
        let t = TestEnv::with_recordings();
        let segments: Vec<Value> =
            ranges.as_array().unwrap().iter().map(|r| json!({"startS": r[0], "endS": r[1]})).collect();
        let err = suggest(&t, MAIN_ID, &[suggestion(500.0, 530.0), segmented(json!(segments))]).err(1);
        assert_eq!(err["kind"], "invalid", "{limit}");
        let message = err["message"].as_str().unwrap();
        assert!(message.contains("suggestions[1]") && message.contains(limit), "{limit}: {message}");
        assert!(!t.env.data_dir.join("highlights").exists(), "{limit}");
    }
}

#[test]
fn a_range_in_the_gap_of_a_segmented_record_is_added_and_one_on_a_segment_is_dropped() {
    let t = TestEnv::with_recordings();
    let mut record = existing("h1", 0.0, 1.0, "kept");
    record["segments"] = json!([{"startS": 100.0, "endS": 130.0}, {"startS": 200.0, "endS": 230.0}]);
    write_file(&t, &file_with(&[record]));
    let out = suggest(&t, MAIN_ID, &[suggestion(140.0, 190.0), suggestion(210.0, 240.0)]).ok();
    assert_eq!(count_added(&out), 1);
    assert_eq!(out["added"][0]["segments"], json!([{"startS": 140.0, "endS": 190.0}]));
    assert_eq!(out["dropped"][0]["index"], 1);
    assert_eq!(out["dropped"][0]["overlaps"], json!({"record": "h1"}));
}

#[test]
fn a_version_1_file_gets_a_suggestion_and_is_written_back_in_the_current_version() {
    let t = TestEnv::with_recordings();
    let old = json!({
        "id": "h1", "recording": MAIN_ID, "startS": 100.0, "endS": 140.0, "kind": "funny",
        "title": "Alt", "reason": "Grund", "rank": 3, "status": "kept", "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    });
    write_file(&t, &json!({"version": 1, "records": [old], "runs": []}).to_string());
    // The old record's range still counts for overlap.
    let out = suggest(&t, MAIN_ID, &[suggestion(110.0, 150.0), suggestion(300.0, 330.0)]).ok();
    assert_eq!(count_added(&out), 1);
    assert_eq!(out["dropped"][0]["overlaps"], json!({"record": "h1"}));
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap()).unwrap();
    assert_eq!(on_disk["version"], 3);
    assert_eq!(on_disk["records"][0]["segments"], json!([{"startS": 100.0, "endS": 140.0}]));
    assert!(on_disk["records"][0].get("startS").is_none());
}

// ---- Running gags ----

fn gag(title: &str, members: &[&str]) -> Value {
    json!({"title": title, "reason": "Kehrt wieder", "members": members})
}

/// Four records h1..h4 from an earlier page, no run closed.
fn with_records(t: &TestEnv) {
    suggest(
        t,
        MAIN_ID,
        &[suggestion(10.0, 40.0), suggestion(100.0, 130.0), suggestion(300.0, 330.0), suggestion(400.0, 430.0)],
    )
    .ok();
}

fn gags_on_disk(t: &TestEnv) -> Value {
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(file_path(t, MAIN_ID)).unwrap()).unwrap();
    on_disk.get("gags").cloned().unwrap_or(Value::Null)
}

#[test]
fn the_object_form_adds_suggestions_and_running_gags_and_the_reply_lists_the_gags() {
    let t = TestEnv::with_recordings();
    with_records(&t);
    let input = json!({"suggestions": [suggestion(700.0, 730.0)], "gags": [gag("Claw", &["h1", "h3"])]});
    let out = suggest_done(&t, MAIN_ID, &input.to_string()).ok();

    assert_eq!(count_added(&out), 1);
    assert_eq!(out["gags"], json!([{"id": "g1", "title": "Claw", "members": ["h1", "h3"]}]));
    assert!(out["run"].is_object());
    let stored = gags_on_disk(&t);
    assert_eq!(stored[0]["id"], "g1");
    assert_eq!(stored[0]["reason"], "Kehrt wieder");
    assert_eq!(stored[0]["model"], MODEL);
    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["gags"], stored);
}

#[test]
fn the_object_form_may_leave_out_either_key() {
    let t = TestEnv::with_recordings();
    with_records(&t);
    let out = suggest_done(&t, MAIN_ID, &json!({"gags": [gag("Claw", &["h1", "h2"])]}).to_string()).ok();
    assert_eq!(out["gags"][0]["id"], "g1");
    let t = TestEnv::with_recordings();
    let out = suggest_done(&t, MAIN_ID, &json!({"suggestions": [suggestion(700.0, 730.0)]}).to_string()).ok();
    assert_eq!(count_added(&out), 1);
    assert!(out.get("gags").is_none(), "{out}");
}

#[test]
fn a_bare_list_still_works_and_creates_no_gags() {
    let t = TestEnv::with_recordings();
    let out = suggest_done(&t, MAIN_ID, &serde_json::to_string(&[suggestion(10.0, 40.0)]).unwrap()).ok();
    assert_eq!(count_added(&out), 1);
    assert!(out.get("gags").is_none(), "{out}");
    assert_eq!(gags_on_disk(&t), Value::Null);
}

#[test]
fn running_gags_without_done_are_rejected_and_nothing_is_written() {
    let t = TestEnv::with_recordings();
    with_records(&t);
    let before = std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap();
    let input = json!({"suggestions": [suggestion(700.0, 730.0)], "gags": [gag("Claw", &["h1", "h2"])]});
    let err = t
        .run_with_stdin(&["highlights", "suggest", "--recording", MAIN_ID, "--model", MODEL], &input.to_string())
        .err(1);
    assert_eq!(err["kind"], "invalid");
    assert!(err["message"].as_str().unwrap().contains("--done"), "{err}");
    assert_eq!(std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap(), before);
}

#[test]
fn a_bad_running_gag_rejects_the_call_naming_it_and_writes_nothing() {
    let cases = [
        ("at least 2", vec![gag("Allein", &["h1"])]),
        ("h99", vec![gag("Fremd", &["h3", "h99"])]),
        ("already in running gag g1", vec![gag("Doppelt", &["h1", "h3"])]),
        ("already in a running gag of this call", vec![gag("A", &["h3", "h4"]), gag("B", &["h4", "h3"])]),
    ];
    for (problem, gags) in cases {
        let t = TestEnv::with_recordings();
        with_records(&t);
        suggest_done(&t, MAIN_ID, &json!({"gags": [gag("Erste", &["h1", "h2"])]}).to_string()).ok();
        let before = std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap();
        let input = json!({"suggestions": [suggestion(700.0, 730.0)], "gags": gags});
        let err = suggest_done(&t, MAIN_ID, &input.to_string()).err(1);
        assert_eq!(err["kind"], "invalid", "{problem}");
        let message = err["message"].as_str().unwrap();
        assert!(message.contains("gags[") && message.contains(problem), "{problem}: {message}");
        assert_eq!(std::fs::read_to_string(file_path(&t, MAIN_ID)).unwrap(), before, "{problem}");
    }
}

#[test]
fn the_object_form_names_a_bad_suggestion_and_an_unknown_field() {
    let t = TestEnv::with_recordings();
    let err = suggest_done(&t, MAIN_ID, &json!({"suggestions": [{"title": "x"}]}).to_string()).err(1);
    assert!(err["message"].as_str().unwrap().contains("suggestions[0]"), "{err}");
    let err = suggest_done(&t, MAIN_ID, &json!({"gag": []}).to_string()).err(1);
    assert!(err["message"].as_str().unwrap().contains("gag"), "{err}");
}
