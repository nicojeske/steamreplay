mod common;

use common::{MAIN_ID, TestEnv};
use serde_json::{Value, json};

fn item(start: Value, end: Value) -> Value {
    json!({"startS": start, "endS": end, "kind": "funny", "title": "Titel", "reason": "Grund", "rank": 3})
}

fn suggest(t: &TestEnv, batch: &[Value]) -> common::Ran {
    t.run_with_stdin(
        &["highlights", "suggest", "--recording", MAIN_ID, "--model", "opus-test"],
        &serde_json::to_string(batch).unwrap(),
    )
}

fn listed(t: &TestEnv) -> Vec<(f64, f64)> {
    let r = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    r["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["startS"].as_f64().unwrap(), r["endS"].as_f64().unwrap()))
        .collect()
}

#[test]
fn suggest_takes_seconds_or_clock_times_and_stores_seconds() {
    let t = TestEnv::with_recordings();
    let batch = [
        item(json!("12:34"), json!("1:01:03")),
        item(json!(1.0), json!(20)),
        item(json!(" 100 "), json!("130.5")),
        item(json!("61:10"), json!("61:40.5")),
        item(json!("0:25"), json!("0:28")),
    ];
    let out = suggest(&t, &batch).ok();
    assert_eq!(out["added"].as_array().unwrap().len(), 5, "{out}");
    assert_eq!(listed(&t), [(1.0, 20.0), (25.0, 28.0), (100.0, 130.5), (754.0, 3663.0), (3670.0, 3700.5)]);
}

/// A second 10 s after a stamp, worked out here by hand-free arithmetic on the fields.
fn parse_end(stamp: &str) -> f64 {
    let n: Vec<f64> = stamp.split(':').map(|p| p.parse().unwrap()).collect();
    n.iter().fold(0.0, |acc, v| acc * 60.0 + v) + 10.0
}

#[test]
fn the_time_stamps_of_page_lines_parse_back_to_the_second_they_were_built_from() {
    let t = TestEnv::with_recordings();
    // Under and over an hour; fractions are cut down on the page.
    t.place_words(MAIN_ID, &[(754.9, "unter"), (3600.0, "genau"), (3650.4, "ueber")]);
    t.place_quiet(MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let mut stamps = Vec::new();
    for page in r["pages"].as_array().unwrap() {
        let text = std::fs::read_to_string(page["path"].as_str().unwrap()).unwrap();
        for line in text.lines() {
            if ["] unter", "] genau", "] ueber"].iter().any(|w| line.starts_with('[') && line.contains(w)) {
                stamps.push(line[1..line.find(']').unwrap()].to_owned());
            }
        }
    }
    assert_eq!(stamps, ["12:34", "1:00:00", "1:00:50"]);
    let batch: Vec<Value> = stamps.iter().map(|s| item(json!(s), json!(parse_end(s)))).collect();
    suggest(&t, &batch).ok();
    let starts: Vec<f64> = listed(&t).iter().map(|r| r.0).collect();
    assert_eq!(starts, [754.0, 3600.0, 3650.0]);
}

#[test]
fn a_malformed_time_rejects_the_batch_naming_item_and_field_and_writes_nothing() {
    for bad in ["1:75", "abc", "-5", "1:2:3:4", "", "1:60:00", "1:00:75", "-1:00"] {
        for field in ["startS", "endS"] {
            let t = TestEnv::with_recordings();
            let mut second = item(json!(50), json!(90));
            second[field] = json!(bad);
            let err = suggest(&t, &[item(json!(10), json!(40)), second]).err(1);
            assert_eq!(err["kind"], "invalid", "{bad:?}");
            let message = err["message"].as_str().unwrap();
            assert!(message.contains("suggestions[1]") && message.contains(field), "{bad:?} {field}: {message}");
            assert!(!t.env.data_dir.join("highlights").exists(), "{bad:?}");
        }
    }
}

#[test]
fn range_checks_still_apply_after_parsing() {
    let t = TestEnv::with_recordings();
    let err = suggest(&t, &[item(json!("2:00"), json!("1:00"))]).err(1);
    assert_eq!(err["kind"], "invalid");
    let err = suggest(&t, &[item(json!("1:00"), json!("10:00:00"))]).err(1);
    assert_eq!(err["kind"], "invalid");
}

fn warm(t: &TestEnv) {
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
}

#[test]
fn scores_and_transcript_flags_take_clock_times_with_the_same_reply_as_seconds() {
    let t = TestEnv::with_recordings();
    warm(&t);
    let secs = t.run(&["scores", "--recording", MAIN_ID, "--from", "30", "--to", "60"]).ok();
    let clock = t.run(&["scores", "--recording", MAIN_ID, "--from", "0:30", "--to", "1:00"]).ok();
    assert_eq!(secs, clock);
    let secs = t.run(&["scores", "--recording", MAIN_ID, "--from", "3600", "--to", "3660.5"]).ok();
    let clock = t.run(&["scores", "--recording", MAIN_ID, "--from", "1:00:00", "--to", "1:01:00.5"]).ok();
    assert_eq!(secs, clock);
    let secs = t.run(&["transcript", "--recording", MAIN_ID, "--from", "0", "--to", "60"]).ok();
    let clock = t.run(&["transcript", "--recording", MAIN_ID, "--from", "0:00", "--to", "1:00"]).ok();
    assert_eq!(secs, clock);
    assert!(!secs["transcript"]["segments"].as_array().unwrap().is_empty());
}

#[test]
fn a_malformed_time_flag_is_a_usage_error_naming_the_flag() {
    let t = TestEnv::with_recordings();
    warm(&t);
    let cases: [(&[&str], &str); 6] = [
        (&["scores", "--from", "1:75", "--to", "100"], "--from"),
        (&["scores", "--from", "1", "--to", "abc"], "--to"),
        (&["transcript", "--from", "1:2:3:4"], "--from"),
        (&["transcript", "--to", ""], "--to"),
        (&["frames", "--at", "-5"], "--at"),
        (&["frames", "--at", "10", "--span", "1:99"], "--span"),
    ];
    for (args, flag) in cases {
        let mut argv = vec![args[0], "--recording", MAIN_ID];
        argv.extend_from_slice(&args[1..]);
        let e = t.run(&argv).err(2);
        assert_eq!(e["kind"], "usage", "{args:?}: {e}");
        assert!(e["message"].as_str().unwrap().contains(flag), "{args:?}: {e}");
    }
}

#[test]
fn the_help_says_both_forms_work() {
    let t = TestEnv::new();
    for cmd in ["frames", "scores", "transcript"] {
        let out = t.run(&[cmd, "--help"]);
        assert!(out.stdout.contains("m:ss"), "{cmd}: {}", out.stdout);
    }
}
