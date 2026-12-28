mod common;

use common::{MAIN_ID, TestEnv};
use serde_json::{Value, json};

fn write_highlights(t: &TestEnv, id: &str, content: &str) -> std::path::PathBuf {
    let dir = t.env.data_dir.join("highlights");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{}.highlights.json", id.replace('/', "__")));
    std::fs::write(&path, content).unwrap();
    path
}

fn record(id: &str, start_s: f64, status: &str) -> Value {
    json!({
        "id": id, "recording": MAIN_ID, "segments": [{"startS": start_s, "endS": start_s + 20.0}], "kind": "funny",
        "title": "Titel", "reason": "Grund", "rank": 3, "status": status, "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    })
}

#[test]
fn list_without_a_highlights_file_is_empty() {
    let t = TestEnv::with_recordings();
    let out = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(out, json!({"records": [], "runs": [], "gags": []}));
}

#[test]
fn list_returns_every_record_and_run_sorted_by_start_time() {
    let t = TestEnv::with_recordings();
    let mut full = record("h3", 300.0, "kept");
    full["quote"] = json!("Das war knapp");
    full["clip"] = json!("clips/a.mp4");
    full["people"] = json!(["Anna"]);
    full["fireshareUrl"] = json!("https://fs.example/v/1");
    let file = json!({
        "version": 2,
        "records": [full, record("h1", 10.0, "suggested"), record("h2", 100.5, "ignored")],
        "runs": [{"finishedAt": "2026-10-16T10:05:00+02:00", "model": "opus", "suggestions": 3}]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let out = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    let ids: Vec<_> = out["records"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["h1", "h2", "h3"]);
    // Optional fields come back as written, and absent ones as their defaults.
    assert_eq!(out["records"][2], file["records"][0]);
    assert_eq!(out["records"][0]["people"], json!([]));
    assert_eq!(out["runs"], file["runs"]);
}

#[test]
fn list_fails_with_parse_on_a_corrupt_or_newer_file_and_leaves_it_alone() {
    let t = TestEnv::with_recordings();
    for content in ["{ not json", r#"{"version": 99, "records": [], "runs": []}"#] {
        let path = write_highlights(&t, MAIN_ID, content);
        let err = t.run(&["highlights", "list", "--recording", MAIN_ID]).err(1);
        assert_eq!(err["kind"], "parse", "{err}");
        assert_eq!(std::fs::read_to_string(path).unwrap(), content);
    }
}

#[test]
fn list_of_an_unknown_recording_is_not_found() {
    let t = TestEnv::with_recordings();
    let err = t.run(&["highlights", "list", "--recording", "custom/bg/bg_1_20200101_000000"]).err(1);
    assert_eq!(err["kind"], "notFound");
}

#[test]
fn list_finds_every_recording_of_the_fake_tree() {
    // Doubles as a check that the helper's id constants are the ids the scanner makes.
    let t = TestEnv::with_recordings();
    for id in [common::MAIN_ID, common::PRUNED_ID, common::EMPTY_ID, common::CLIP_ID] {
        let out = t.run(&["highlights", "list", "--recording", id]).ok();
        assert_eq!(out, json!({"records": [], "runs": [], "gags": []}), "{id}");
    }
}

#[test]
fn list_shows_a_suggestion_the_app_ignored_with_everything_claude_proposed() {
    let t = TestEnv::with_recordings();
    let batch = json!([{"startS": 10.0, "endS": 40.5, "kind": "fail", "title": "Titel", "reason": "Grund", "quote": "Oh nein", "rank": 4}]);
    let suggested = t
        .run_with_stdin(&["highlights", "suggest", "--recording", MAIN_ID, "--model", "opus"], &batch.to_string())
        .ok();
    let id = suggested["added"][0]["id"].as_str().unwrap();
    let before = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();

    // The app decides through the core.
    steamreplay_core::highlights::ignore(&t.env.data_dir, MAIN_ID, 0.0, id).unwrap();

    let out = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    let mut expected = before["records"][0].clone();
    expected["status"] = json!("ignored");
    assert_eq!(out["records"], json!([expected]));
}

#[test]
fn list_shows_a_suggestion_the_app_approved_and_uploaded_with_its_clip_path_people_and_link() {
    let t = TestEnv::with_recordings();
    let batch =
        json!([{"startS": 10.0, "endS": 40.5, "kind": "funny", "title": "Titel", "reason": "Grund", "rank": 5}]);
    let suggested = t
        .run_with_stdin(&["highlights", "suggest", "--recording", MAIN_ID, "--model", "opus"], &batch.to_string())
        .ok();
    let id = suggested["added"][0]["id"].as_str().unwrap();
    let before = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();

    // The app approves through the core; its exporter writes the clip.
    let saved = steamreplay_core::highlights::TitledSegments {
        segments: vec![steamreplay_core::highlights::Segment { start_s: 8.0, end_s: 42.0 }],
        title: "Mein Titel".into(),
    };
    let expected_status = steamreplay_core::highlights::Status::Suggested;
    let people = ["Nico".to_owned(), "Jonas".to_owned()];
    steamreplay_core::highlights::approve(&t.env.data_dir, MAIN_ID, 0.0, id, expected_status, &saved, &people, |req| {
        std::fs::write(req.out, "clip").unwrap();
        Ok(())
    })
    .unwrap();
    // Then the clip's upload to Fireshare finishes.
    let link = "https://fireshare.example/w/abc";
    steamreplay_core::highlights::record_upload(&t.env.data_dir, MAIN_ID, 0.0, id, link).unwrap();

    let out = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    let clip = steamreplay_core::highlights::clip_path(&t.env.data_dir, MAIN_ID, id);
    let mut expected = before["records"][0].clone();
    expected["status"] = json!("kept");
    expected["segments"] = json!([{"startS": 8.0, "endS": 42.0}]);
    expected["title"] = json!("Mein Titel");
    expected["clip"] = json!(clip.to_str().unwrap());
    expected["people"] = json!(["Nico", "Jonas"]);
    expected["fireshareUrl"] = json!(link);
    assert_eq!(out["records"], json!([expected]));
    assert!(clip.exists());
}

#[test]
fn list_without_recording_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    assert_eq!(t.run(&["highlights", "list"]).err(2)["kind"], "usage");
}

fn record_at(id: &str, created_at: &str) -> Value {
    let mut r = record(id, 10.0, "suggested");
    r["createdAt"] = json!(created_at);
    r
}

fn record_ids(out: &Value) -> Vec<&str> {
    out["records"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect()
}

#[test]
fn list_since_keeps_records_created_at_or_after_the_instant_in_any_offset() {
    let t = TestEnv::with_recordings();
    let file = json!({
        "version": 2,
        "records": [
            record_at("before", "2026-10-16T10:59:59.999+02:00"),
            record_at("at", "2026-10-16T11:00:00+02:00"),
            // Before "2026-10-16T11:00:00+02:00" as a string, but 30 minutes after it as an instant.
            record_at("after", "2026-10-16T09:30:00.250Z"),
        ],
        "runs": [{"finishedAt": "2026-10-16T10:05:00+02:00", "model": "opus", "suggestions": 3}]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    for since in ["2026-10-16T09:00:00Z", "2026-10-16T11:00:00+02:00", "2026-10-16T10:00:00+01:00"] {
        let out = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", since]).ok();
        assert_eq!(record_ids(&out), ["at", "after"], "since {since}");
        assert_eq!(out["runs"], file["runs"]);
    }
}

#[test]
fn list_since_a_malformed_time_is_a_usage_error_naming_the_flag() {
    let t = TestEnv::with_recordings();
    for since in ["yesterday", "2026-10-16", "2026-10-16T10:00:00", ""] {
        let err = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", since]).err(2);
        assert_eq!(err["kind"], "usage", "{err}");
        assert!(err["message"].as_str().unwrap().contains("--since"), "{err}");
    }
}

fn placed(id: &str, start_s: f64, end_s: f64, kind: &str, rank: u8, title: &str, created_at: &str) -> Value {
    let mut r = record_at(id, created_at);
    r["segments"] = json!([{"startS": start_s, "endS": end_s}]);
    r["kind"] = json!(kind);
    r["rank"] = json!(rank);
    r["title"] = json!(title);
    r
}

#[test]
fn list_lines_prints_one_line_per_record_in_time_order_with_hours_from_an_hour_on() {
    let t = TestEnv::with_recordings();
    let file = json!({
        "version": 2,
        "records": [
            placed("c", 3599.9, 3605.0, "story", 2, "Über die Brücke", "2026-10-16T10:00:00+02:00"),
            placed("a", 5.0, 65.5, "funny", 5, "Erster", "2026-10-16T10:00:00+02:00"),
            placed("b", 754.0, 780.0, "fail", 4, "Zweiter", "2026-10-16T10:00:00+02:00"),
        ],
        "runs": []
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--lines"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert_eq!(
        ran.stdout,
        "0:05–1:05 | funny | 5 | Erster\n12:34–13:00 | fail | 4 | Zweiter\n59:59–1:00:05 | story | 2 | Über die Brücke\n"
    );
    assert_eq!(ran.stderr, "");
}

#[test]
fn list_lines_with_since_filters_like_the_json_form() {
    let t = TestEnv::with_recordings();
    let file = json!({
        "version": 2,
        "records": [
            placed("old", 10.0, 20.0, "funny", 3, "Alt", "2026-10-16T09:00:00+02:00"),
            placed("new", 30.0, 40.0, "hype", 4, "Neu", "2026-10-16T11:00:00+02:00"),
        ],
        "runs": []
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", "2026-10-16T10:00:00+02:00", "--lines"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert_eq!(ran.stdout, "0:30–0:40 | hype | 4 | Neu\n");
}

#[test]
fn list_lines_without_matching_records_prints_nothing_and_succeeds() {
    let t = TestEnv::with_recordings();
    let none = t.run(&["highlights", "list", "--recording", MAIN_ID, "--lines"]);
    assert_eq!((none.code, none.stdout.as_str(), none.stderr.as_str()), (0, "", ""));
    let file = json!({"version": 2, "records": [record_at("a", "2026-10-16T09:00:00+02:00")], "runs": []});
    write_highlights(&t, MAIN_ID, &file.to_string());
    let since =
        t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", "2026-10-17T00:00:00+02:00", "--lines"]);
    assert_eq!((since.code, since.stdout.as_str(), since.stderr.as_str()), (0, "", ""));
}

#[test]
fn list_lines_errors_stay_json_on_stderr() {
    let t = TestEnv::with_recordings();
    let err = t.run(&["highlights", "list", "--recording", "nope", "--lines"]).err(1);
    assert_eq!(err["kind"], "notFound", "{err}");
}

#[test]
fn list_help_describes_lines() {
    let t = TestEnv::with_recordings();
    let ran = t.run(&["highlights", "list", "--help"]);
    assert_eq!(ran.code, 0);
    assert!(ran.stdout.contains("--lines"), "{}", ran.stdout);
}

#[test]
fn list_shows_each_record_of_a_version_1_file_with_its_range_as_one_segment() {
    let t = TestEnv::with_recordings();
    let old = json!({
        "id": "h1", "recording": MAIN_ID, "startS": 10.0, "endS": 40.5, "kind": "funny",
        "title": "Alt", "reason": "Grund", "rank": 3, "status": "suggested", "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    });
    write_highlights(&t, MAIN_ID, &json!({"version": 1, "records": [old], "runs": []}).to_string());
    let out = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(out["records"][0]["segments"], json!([{"startS": 10.0, "endS": 40.5}]));
    assert!(out["records"][0].get("startS").is_none());
}

#[test]
fn list_lines_joins_the_segments_of_a_record_with_a_plus() {
    let t = TestEnv::with_recordings();
    let mut feed = placed("a", 0.0, 1.0, "funny", 3, "Feed", "2026-10-16T10:00:00+02:00");
    feed["segments"] = json!([{"startS": 4288.0, "endS": 4318.0}, {"startS": 4337.0, "endS": 4368.0}]);
    let single = placed("b", 5.0, 65.5, "funny", 5, "Erster", "2026-10-16T10:00:00+02:00");
    write_highlights(&t, MAIN_ID, &json!({"version": 2, "records": [feed, single], "runs": []}).to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--lines"]);
    assert_eq!(ran.stdout, "0:05–1:05 | funny | 5 | Erster\n1:11:28–1:11:58 + 1:12:17–1:12:48 | funny | 3 | Feed\n");
}

#[test]
fn list_carries_gags_and_lines_print_one_per_gag_after_the_records() {
    let t = TestEnv::with_recordings();
    let stamp = "2026-10-16T10:00:00+02:00";
    let gag = json!({
        "id": "g1", "title": "Nico vs. Claw", "reason": "Kehrt wieder", "members": ["c", "a"],
        "model": "opus", "createdAt": stamp
    });
    let mut setup = placed("b", 100.0, 130.0, "fail", 4, "Zwei Teile", stamp);
    setup["segments"] = json!([{"startS": 100.0, "endS": 130.0}, {"startS": 150.0, "endS": 160.0}]);
    let file = json!({
        "version": 2,
        "records": [
            placed("c", 3599.9, 3605.0, "story", 2, "Spät", stamp),
            placed("a", 5.0, 65.5, "funny", 5, "Erster", stamp),
            setup,
        ],
        "runs": [],
        "gags": [gag]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());

    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(listed["gags"], file["gags"]);

    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--lines"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert_eq!(
        ran.stdout,
        "0:05–1:05 | funny | 5 | Erster\n1:40–2:10 + 2:30–2:40 | fail | 4 | Zwei Teile\n59:59–1:00:05 | story | 2 | Spät\n\
         gag | Nico vs. Claw | 0:05–1:05, 59:59–1:00:05\n"
    );
}

#[test]
fn list_shows_a_gag_a_person_started_like_any_other() {
    let t = TestEnv::with_recordings();
    let stamp = "2026-10-16T10:00:00+02:00";
    let file = json!({
        "version": 2, "records": [placed("h1", 5.0, 65.5, "funny", 5, "Der Hut", stamp)], "runs": []
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let later = "2026-10-17T10:00:00+02:00";
    steamreplay_core::highlights::start_gag(&t.env.data_dir, MAIN_ID, "h1", later).unwrap();

    let listed = t.run(&["highlights", "list", "--recording", MAIN_ID]).ok();
    assert_eq!(
        listed["gags"],
        json!([{"id": "g1", "title": "Der Hut", "reason": "", "members": ["h1"], "model": "person", "createdAt": later}])
    );

    let lines = t.run(&["highlights", "list", "--recording", MAIN_ID, "--lines", "--since", later]);
    assert_eq!(lines.stdout, "gag | Der Hut | 0:05–1:05\n");
}

#[test]
fn list_lines_skips_a_gag_created_before_since_none_of_whose_members_are_listed() {
    let t = TestEnv::with_recordings();
    let old = "2026-10-16T10:00:00+02:00";
    let gag = json!({
        "id": "g1", "title": "Nico vs. Claw", "reason": "Kehrt wieder", "members": ["a"],
        "model": "opus", "createdAt": old
    });
    let file = json!({
        "version": 2,
        "records": [placed("a", 5.0, 65.5, "funny", 5, "Erster", old)],
        "runs": [],
        "gags": [gag]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", "2026-10-17T00:00:00+02:00", "--lines"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert_eq!(ran.stdout, "");
}

#[test]
fn list_lines_prints_a_gag_created_in_the_window_with_all_its_members_including_earlier_ones() {
    let t = TestEnv::with_recordings();
    let old = "2026-10-16T10:00:00+02:00";
    let new = "2026-10-18T10:00:00+02:00";
    let gag = json!({
        "id": "g1", "title": "Nico vs. Claw", "reason": "Kehrt wieder", "members": ["c", "a", "b"],
        "model": "opus", "createdAt": new
    });
    let file = json!({
        "version": 2,
        "records": [
            placed("c", 3599.9, 3605.0, "story", 2, "Spät", new),
            placed("a", 5.0, 65.5, "funny", 5, "Erster", old),
            placed("b", 100.0, 130.0, "fail", 4, "Zweiter", old),
        ],
        "runs": [],
        "gags": [gag]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", "2026-10-17T00:00:00+02:00", "--lines"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert_eq!(
        ran.stdout,
        "59:59–1:00:05 | story | 2 | Spät\ngag | Nico vs. Claw | 0:05–1:05, 1:40–2:10, 59:59–1:00:05\n"
    );
}

#[test]
fn list_lines_prints_an_older_gag_with_all_its_members_when_one_member_is_listed() {
    let t = TestEnv::with_recordings();
    let old = "2026-10-16T10:00:00+02:00";
    let new = "2026-10-18T10:00:00+02:00";
    let gag = json!({
        "id": "g1", "title": "Nico vs. Claw", "reason": "Kehrt wieder", "members": ["a", "c"],
        "model": "opus", "createdAt": old
    });
    let file = json!({
        "version": 2,
        "records": [
            placed("a", 5.0, 65.5, "funny", 5, "Erster", old),
            placed("c", 3599.9, 3605.0, "story", 2, "Spät", new),
        ],
        "runs": [],
        "gags": [gag]
    });
    write_highlights(&t, MAIN_ID, &file.to_string());
    let ran = t.run(&["highlights", "list", "--recording", MAIN_ID, "--since", "2026-10-17T00:00:00+02:00", "--lines"]);
    assert_eq!(ran.stdout, "59:59–1:00:05 | story | 2 | Spät\ngag | Nico vs. Claw | 0:05–1:05, 59:59–1:00:05\n");
}
