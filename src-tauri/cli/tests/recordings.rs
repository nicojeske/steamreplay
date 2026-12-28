mod common;

use chrono::TimeZone;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, PRUNED_ID, TestEnv};
use serde_json::{Value, json};

fn ids(out: &Value) -> Vec<&str> {
    out.as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect()
}

fn find<'a>(out: &'a Value, id: &str) -> &'a Value {
    out.as_array().unwrap().iter().find(|r| r["id"] == id).unwrap()
}

fn highlights_path(t: &TestEnv, id: &str) -> std::path::PathBuf {
    let dir = t.env.data_dir.join("highlights");
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(format!("{}.highlights.json", id.replace('/', "__")))
}

fn write_highlights(t: &TestEnv, id: &str, content: &Value) {
    std::fs::write(highlights_path(t, id), content.to_string()).unwrap();
}

fn record(id: &str, status: &str) -> Value {
    json!({
        "id": id, "recording": MAIN_ID, "startS": 10.0, "endS": 30.0, "kind": "funny",
        "title": "Titel", "reason": "Grund", "rank": 3, "status": status, "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    })
}

#[test]
fn lists_all_recordings_newest_first_with_their_fields() {
    let t = TestEnv::with_recordings();
    let out = t.run(&["recordings"]).ok();
    assert_eq!(ids(&out), [EMPTY_ID, MAIN_ID, PRUNED_ID, CLIP_ID]);
    assert_eq!(
        out[1],
        json!({
            "id": MAIN_ID, "kind": "background", "game": "App 1445790", "appId": "1445790",
            "startedAt": "2026-10-15T21:01:20", "durationS": 3720.0, "markerCount": 2,
            "gamingNight": "2026-10-15", "gathered": false, "counts": {"suggested": 0, "kept": 0, "ignored": 0}
        })
    );
    assert_eq!(out[3]["kind"], "clip");
    assert_eq!(out[3]["durationS"], 6.0);
}

#[test]
fn without_the_override_no_recordings_are_found() {
    let t = TestEnv::new();
    assert_eq!(t.run(&["recordings"]).ok(), json!([]));
}

#[test]
fn kind_and_min_length_filters_narrow_the_list() {
    let t = TestEnv::with_recordings();
    assert_eq!(ids(&t.run(&["recordings", "--kind", "clip"]).ok()), [CLIP_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--kind", "background"]).ok()), [EMPTY_ID, MAIN_ID, PRUNED_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--min-length", "120"]).ok()), [MAIN_ID]);
    // Inclusive bound.
    assert_eq!(ids(&t.run(&["recordings", "--min-length", "6"]).ok()), [MAIN_ID, PRUNED_ID, CLIP_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--kind", "background", "--min-length", "120"]).ok()), [MAIN_ID]);
}

#[test]
fn game_filter_is_a_case_insensitive_substring() {
    let t = TestEnv::with_recordings();
    assert_eq!(ids(&t.run(&["recordings", "--game", "app 1623"]).ok()), [EMPTY_ID, PRUNED_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--game", "nothing"]).ok()), Vec::<&str>::new());
}

#[test]
fn days_count_back_from_now() {
    // Now is 2026-10-20 12:00.
    let t = TestEnv::with_recordings();
    assert_eq!(ids(&t.run(&["recordings", "--days", "5"]).ok()), [EMPTY_ID, MAIN_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--days", "10"]).ok()), [EMPTY_ID, MAIN_ID, PRUNED_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--days", "0"]).ok()), Vec::<&str>::new());
}

#[test]
fn since_and_until_are_whole_days_inclusive() {
    let t = TestEnv::with_recordings();
    assert_eq!(ids(&t.run(&["recordings", "--since", "2026-10-15"]).ok()), [EMPTY_ID, MAIN_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--since", "2026-10-16"]).ok()), [EMPTY_ID]);
    assert_eq!(ids(&t.run(&["recordings", "--until", "2026-10-15"]).ok()), [MAIN_ID, PRUNED_ID, CLIP_ID]);
    assert_eq!(
        ids(&t.run(&["recordings", "--since", "2026-10-10", "--until", "2026-10-15"]).ok()),
        [MAIN_ID, PRUNED_ID]
    );
}

#[test]
fn gaming_night_switches_at_six_in_the_morning() {
    let t = TestEnv::with_recordings();
    for name in ["bg_1_20261001_055959", "bg_1_20261001_060000"] {
        std::fs::create_dir_all(t.recordings_root().join("video").join(name)).unwrap();
    }
    let out = t.run(&["recordings", "--since", "2026-09-30", "--until", "2026-10-01"]).ok();
    // Newest first: 06:00 sharp counts to its own day, 05:59:59 to the day before.
    assert_eq!(out[0]["startedAt"], "2026-10-01T06:00:00");
    assert_eq!(out[0]["gamingNight"], "2026-10-01");
    assert_eq!(out[1]["startedAt"], "2026-10-01T05:59:59");
    assert_eq!(out[1]["gamingNight"], "2026-09-30");
    // The fake tree's clip started at 01:11 on the 13th, the empty recording at 10:00 on the 16th.
    let all = t.run(&["recordings"]).ok();
    assert_eq!(find(&all, CLIP_ID)["gamingNight"], "2026-09-12");
    assert_eq!(find(&all, EMPTY_ID)["gamingNight"], "2026-10-16");
}

#[test]
fn gaming_nights_go_by_the_zones_clock_not_by_utc() {
    let mut t = TestEnv::with_recordings();
    t.env.zone = |utc| chrono_tz::Europe::Berlin.from_utc_datetime(&utc).naive_local();
    // 05:59:59 and 06:00 CET: read as the clock's own time, both would count to the day before.
    for name in ["bg_1_20261202_045959", "bg_1_20261202_050000"] {
        std::fs::create_dir_all(t.recordings_root().join("video").join(name)).unwrap();
    }
    let out = t.run(&["recordings", "--since", "2026-12-01"]).ok();
    assert_eq!(out[0]["startedAt"], "2026-12-02T06:00:00");
    assert_eq!(out[0]["gamingNight"], "2026-12-02");
    assert_eq!(out[1]["startedAt"], "2026-12-02T05:59:59");
    assert_eq!(out[1]["gamingNight"], "2026-12-01");
}

#[test]
fn days_count_back_in_elapsed_time_not_clock_time() {
    let mut t = TestEnv::new();
    t.env.zone = |utc| chrono_tz::Europe::Berlin.from_utc_datetime(&utc).naive_local();
    t.env.now = chrono::DateTime::parse_from_rfc3339("2026-10-25T12:00:00+01:00").unwrap();
    let root = t.recordings_root();
    // One day back from then is 11:00 UTC, which the clock then showed as 13:00, not 12:00.
    for name in ["bg_1_20261024_105959", "bg_1_20261024_110000"] {
        std::fs::create_dir_all(root.join("video").join(name)).unwrap();
    }
    t.set_setting("recordingsRootOverride", root.to_string_lossy().into_owned().into());
    let out = t.run(&["recordings", "--days", "1"]).ok();
    assert_eq!(ids(&out), ["custom/bg/bg_1_20261024_110000"]);
}

#[test]
fn since_and_until_filter_on_the_gaming_night_not_the_start_date() {
    let t = TestEnv::with_recordings();
    for name in ["bg_1_20261001_055959", "bg_1_20261001_060000"] {
        std::fs::create_dir_all(t.recordings_root().join("video").join(name)).unwrap();
    }
    let started = |args: &[&str]| -> Vec<String> {
        t.run(args).ok().as_array().unwrap().iter().map(|r| r["startedAt"].as_str().unwrap().to_owned()).collect()
    };
    // The 05:59:59 recording belongs to the night of the 30th.
    assert_eq!(started(&["recordings", "--since", "2026-10-01", "--until", "2026-10-01"]), ["2026-10-01T06:00:00"]);
    assert_eq!(started(&["recordings", "--since", "2026-09-30", "--until", "2026-09-30"]), ["2026-10-01T05:59:59"]);
    // The clip started at 01:11 on the 13th: night of the 12th.
    assert_eq!(ids(&t.run(&["recordings", "--until", "2026-09-12"]).ok()), [CLIP_ID]);
    assert!(!ids(&t.run(&["recordings", "--since", "2026-09-13", "--until", "2026-09-13"]).ok()).contains(&CLIP_ID));
}

#[test]
fn gathered_last_run_and_counts_follow_the_highlights_file() {
    let t = TestEnv::with_recordings();
    let file = json!({
        "version": 1,
        "records": [
            record("h1", "suggested"), record("h2", "suggested"), record("h3", "kept"), record("h4", "ignored"),
            record("h5", "ignored"), record("h6", "ignored")
        ],
        "runs": [
            {"finishedAt": "2026-10-16T10:05:00+02:00", "model": "opus", "suggestions": 4},
            {"finishedAt": "2026-10-17T09:00:00+02:00", "model": "opus", "suggestions": 2}
        ]
    });
    write_highlights(&t, MAIN_ID, &file);
    // Records but no run yet: not gathered.
    write_highlights(&t, PRUNED_ID, &json!({"version": 1, "records": [record("p1", "suggested")], "runs": []}));
    let out = t.run(&["recordings"]).ok();
    let main = find(&out, MAIN_ID);
    assert_eq!(main["gathered"], true);
    assert_eq!(main["lastRunAt"], "2026-10-17T09:00:00+02:00");
    assert_eq!(main["counts"], json!({"suggested": 2, "kept": 1, "ignored": 3}));
    let pruned = find(&out, PRUNED_ID);
    assert_eq!(pruned["gathered"], false);
    assert!(pruned.get("lastRunAt").is_none());
    assert_eq!(pruned["counts"], json!({"suggested": 1, "kept": 0, "ignored": 0}));
    let clip = find(&out, CLIP_ID);
    assert_eq!(clip["gathered"], false);
    assert_eq!(clip["counts"], json!({"suggested": 0, "kept": 0, "ignored": 0}));
}

#[test]
fn a_corrupt_highlights_file_fails_the_listing_with_parse() {
    let t = TestEnv::with_recordings();
    std::fs::write(highlights_path(&t, MAIN_ID), "{ nope").unwrap();
    assert_eq!(t.run(&["recordings"]).err(1)["kind"], "parse");
}

#[test]
fn bad_flag_values_are_usage_errors() {
    let t = TestEnv::with_recordings();
    for args in [
        &["recordings", "--kind", "video"][..],
        &["recordings", "--since", "yesterday"],
        &["recordings", "--until", "2026-13-40"],
        &["recordings", "--days", "x"],
        &["recordings", "--min-length", "-5"],
        &["recordings", "--days", "3", "--since", "2026-10-01"],
        &["recordings", "--until", "2026-10-01", "--days", "3"],
        &["recordings", "--since", "2026-10-20", "--until", "2026-10-01"],
    ] {
        let err = t.run(args).err(2);
        assert_eq!(err["kind"], "usage", "{args:?}: {err}");
    }
}
