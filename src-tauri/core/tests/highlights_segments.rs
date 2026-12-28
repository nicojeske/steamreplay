//! Records with segments: reading old files, validating suggestions, the overlap rule and
//! approving, all through the public `highlights` API.

use serde_json::{Value, json};
use steamreplay_core::error::AppResult;
use steamreplay_core::highlights::{self, ClipRequest, Segment, Status, Suggestion, TitledSegments};

const ID: &str = "clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";
const DURATION: f64 = 3600.0;

fn seg(start_s: f64, end_s: f64) -> Segment {
    Segment { start_s, end_s }
}

fn item(segments: Value) -> Value {
    json!({"segments": segments, "kind": "funny", "title": "Feed", "reason": "Setup und Pointe", "rank": 4})
}

fn flat(start_s: f64, end_s: f64) -> Value {
    json!({"startS": start_s, "endS": end_s, "kind": "funny", "title": "Feed", "reason": "Grund", "rank": 4})
}

fn parse(value: &Value) -> Result<Suggestion, String> {
    Suggestion::from_json(value, DURATION)
}

fn suggestion(segments: &[(f64, f64)]) -> Suggestion {
    Suggestion { segments: segments.iter().map(|&(s, e)| seg(s, e)).collect(), ..parse(&flat(0.0, 1.0)).unwrap() }
}

fn add(dir: &std::path::Path, batch: &[Suggestion]) -> highlights::Suggested {
    highlights::add_suggestions(dir, ID, 0.0, "opus", AT, batch, false).unwrap()
}

fn write_file(dir: &std::path::Path, content: &str) {
    let path = highlights::path(dir, ID);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn on_disk(dir: &std::path::Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(highlights::path(dir, ID)).unwrap()).unwrap()
}

// ---- Storage ----

fn v1_record(id: &str, start: &str, end: &str) -> String {
    format!(
        r#"{{"id":"{id}","recording":"{ID}","startS":{start},"endS":{end},"kind":"funny","title":"Alt","reason":"Grund","rank":3,"status":"suggested","model":"opus","createdAt":"{AT}","future":{{"a":[1,2.50]}}}}"#
    )
}

#[test]
fn a_version_1_file_reads_each_record_as_one_segment() {
    let dir = tempfile::tempdir().unwrap();
    write_file(dir.path(), &format!(r#"{{"version":1,"records":[{}],"runs":[]}}"#, v1_record("h1", "10", "40.5")));

    let record = highlights::load(dir.path(), ID, 0.0).unwrap().records.remove(0);

    assert_eq!(record.segments, [seg(10.0, 40.5)]);
    assert_eq!((record.start_s(), record.end_s()), (10.0, 40.5));
}

#[test]
fn a_version_1_file_is_written_back_as_version_2_keeping_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    write_file(
        dir.path(),
        &format!(r#"{{"version":1,"records":[{}],"runs":[],"extra":1}}"#, v1_record("h1", "10", "1.5e2")),
    );

    add(dir.path(), &[suggestion(&[(300.0, 330.0)])]);

    let text = std::fs::read_to_string(highlights::path(dir.path(), ID)).unwrap();
    // The times keep the text they had; nothing else of the record moves.
    assert!(text.contains(r#""segments":[{"startS":10,"endS":1.5e2}]"#), "{text}");
    assert!(text.contains(r#""future":{"a":[1,2.50]}"#), "{text}");
    let file = on_disk(dir.path());
    assert_eq!(file["version"], 2);
    assert_eq!(file["extra"], 1);
    let first = &file["records"][0];
    assert!(first.get("startS").is_none() && first.get("endS").is_none());
    assert_eq!(file["records"][1]["segments"], json!([{"startS": 300.0, "endS": 330.0}]));
}

#[test]
fn a_decision_on_a_version_1_record_writes_version_2() {
    let dir = tempfile::tempdir().unwrap();
    write_file(
        dir.path(),
        &format!(
            r#"{{"version":1,"records":[{},{}],"runs":[]}}"#,
            v1_record("h1", "10", "40"),
            v1_record("h2", "50", "60")
        ),
    );

    highlights::ignore(dir.path(), ID, 0.0, "h1").unwrap();

    let file = on_disk(dir.path());
    assert_eq!(file["version"], 2);
    assert_eq!(file["records"][0]["segments"], json!([{"startS": 10, "endS": 40}]));
    assert_eq!(file["records"][1]["segments"], json!([{"startS": 50, "endS": 60}]));
    assert_eq!(file["records"][0]["status"], "ignored");
}

#[test]
fn one_and_three_segment_records_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let batch = [suggestion(&[(100.0, 130.5)]), suggestion(&[(1000.0, 1030.0), (1100.0, 1120.0), (1150.0, 1160.5)])];

    let added = add(dir.path(), &batch).added;

    let listed = highlights::list(dir.path(), ID, 0.0).unwrap().records;
    assert_eq!(listed, added);
    assert_eq!(listed[0].segments, [seg(100.0, 130.5)]);
    assert_eq!(listed[1].segments, [seg(1000.0, 1030.0), seg(1100.0, 1120.0), seg(1150.0, 1160.5)]);
    assert_eq!((listed[1].start_s(), listed[1].end_s()), (1000.0, 1160.5));
    assert_eq!(on_disk(dir.path())["version"], 3);
}

#[test]
fn a_file_of_a_newer_version_is_still_refused() {
    let dir = tempfile::tempdir().unwrap();
    write_file(dir.path(), r#"{"version":4,"records":[],"runs":[]}"#);
    assert!(highlights::load(dir.path(), ID, 0.0).is_err());
}

// ---- Input ----

#[test]
fn a_suggestion_takes_either_start_and_end_or_segments() {
    let flat_one = parse(&flat(10.0, 40.0)).unwrap();
    let as_segments = parse(&item(json!([{"startS": 10.0, "endS": 40.0}]))).unwrap();
    assert_eq!(flat_one.segments, [seg(10.0, 40.0)]);
    assert_eq!(as_segments.segments, flat_one.segments);

    let both = parse(&json!({"startS": 1, "endS": 2, "segments": [{"startS": 1, "endS": 2}],
        "kind": "funny", "title": "T", "reason": "R", "rank": 3}));
    assert!(both.unwrap_err().contains("segments"));
}

#[test]
fn segment_times_may_be_clock_times_like_the_flat_form() {
    let s = parse(&item(json!([{"startS": "11:28", "endS": "11:58"}, {"startS": "12:17", "endS": 770}]))).unwrap();
    assert_eq!(s.segments, [seg(688.0, 718.0), seg(737.0, 770.0)]);
}

#[test]
fn three_segments_within_three_minutes_are_accepted_including_the_exact_limit() {
    let ok = item(json!([{"startS": 0, "endS": 10}, {"startS": 20, "endS": 30}, {"startS": 170, "endS": 180}]));
    assert_eq!(parse(&ok).unwrap().segments.len(), 3);
}

#[test]
fn every_broken_limit_is_refused_with_a_message_naming_it() {
    let cases: [(&str, Value, &str); 10] = [
        ("no segments", item(json!([])), "at least one segment"),
        (
            "4 segments",
            item(json!([
                {"startS": 0, "endS": 10}, {"startS": 20, "endS": 30},
                {"startS": 40, "endS": 50}, {"startS": 60, "endS": 70}
            ])),
            "at most 3 segments",
        ),
        ("181 s span", item(json!([{"startS": 0, "endS": 10}, {"startS": 100, "endS": 181}])), "180 s"),
        ("unordered", item(json!([{"startS": 100, "endS": 110}, {"startS": 0, "endS": 10}])), "time order"),
        ("overlapping", item(json!([{"startS": 0, "endS": 20}, {"startS": 10, "endS": 30}])), "overlap"),
        ("touching", item(json!([{"startS": 0, "endS": 20}, {"startS": 20, "endS": 30}])), "touch"),
        (
            "touching within a millisecond",
            item(json!([{"startS": 0, "endS": 20}, {"startS": 20.0004, "endS": 30}])),
            "touch",
        ),
        ("end before start", item(json!([{"startS": 20, "endS": 10}])), "endS must be after startS"),
        (
            "past the recording",
            item(json!([{"startS": 0, "endS": 10}, {"startS": 3500, "endS": 3601}])),
            "past the end",
        ),
        ("negative", item(json!([{"startS": -1, "endS": 10}])), "negative"),
    ];
    for (name, value, expected) in cases {
        let message = parse(&value).unwrap_err();
        assert!(message.contains(expected), "{name}: {message}");
        assert!(message.contains("segments"), "{name}: {message}");
    }
}

#[test]
fn a_single_range_has_the_same_three_minute_limit() {
    assert!(parse(&flat(0.0, 180.0)).is_ok());
    assert!(parse(&flat(0.0, 181.0)).unwrap_err().contains("180 s"));
}

// ---- Overlap ----

#[test]
fn a_new_range_overlapping_one_segment_of_a_record_is_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let first = add(dir.path(), &[suggestion(&[(100.0, 130.0), (200.0, 230.0)])]).added;

    let out = add(dir.path(), &[suggestion(&[(210.0, 240.0)])]);

    assert!(out.added.is_empty());
    assert_eq!(out.dropped[0].overlaps, highlights::Overlap::Record(first[0].id.clone()));
}

#[test]
fn a_new_range_in_the_gap_of_a_record_is_added() {
    let dir = tempfile::tempdir().unwrap();
    add(dir.path(), &[suggestion(&[(100.0, 130.0), (200.0, 230.0)])]);

    let out = add(dir.path(), &[suggestion(&[(140.0, 190.0)])]);

    assert_eq!(out.added.len(), 1);
    assert!(out.dropped.is_empty());
}

#[test]
fn any_segment_of_a_new_item_overlapping_any_segment_of_an_earlier_batch_item_drops_it() {
    let dir = tempfile::tempdir().unwrap();
    let batch = [
        suggestion(&[(100.0, 130.0), (200.0, 230.0)]),
        suggestion(&[(0.0, 20.0), (205.0, 225.0)]), // its second segment sits in item 0's second
        suggestion(&[(140.0, 190.0)]),              // in the gap
    ];

    let out = add(dir.path(), &batch);

    assert_eq!(out.added.len(), 2);
    assert_eq!((out.dropped[0].index, &out.dropped[0].overlaps), (1, &highlights::Overlap::BatchIndex(0)));
}

// ---- Approve ----

#[test]
fn approving_saves_every_segment_and_hands_them_to_the_exporter() {
    let dir = tempfile::tempdir().unwrap();
    let id = add(dir.path(), &[suggestion(&[(100.0, 130.0), (150.0, 170.0)])]).added.remove(0).id;
    let saved = TitledSegments {
        segments: vec![seg(101.0, 129.0), seg(150.5, 175.0), seg(200.0, 210.0)],
        title: "Feed".into(),
    };
    let mut asked = Vec::new();

    let kept = highlights::approve(
        dir.path(),
        ID,
        0.0,
        &id,
        Status::Suggested,
        &saved,
        &[],
        |req: &ClipRequest| -> AppResult<()> {
            asked = req.segments.to_vec();
            std::fs::write(req.out, "clip").unwrap();
            Ok(())
        },
    )
    .unwrap();

    assert_eq!(asked, saved.segments);
    assert_eq!(kept.segments, saved.segments);
    assert_eq!(highlights::list(dir.path(), ID, 0.0).unwrap().records[0].segments, saved.segments);
    let record = &on_disk(dir.path())["records"][0];
    assert!(record.get("startS").is_none());
    assert_eq!(record["segments"][2], json!({"startS": 200.0, "endS": 210.0}));
}

#[test]
fn a_suggestion_cut_into_more_than_three_segments_is_kept_with_all_of_them() {
    let dir = tempfile::tempdir().unwrap();
    let id = add(dir.path(), &[suggestion(&[(100.0, 160.0)])]).added.remove(0).id;
    let cut = [(100.0, 105.0), (110.0, 120.0), (125.0, 130.0), (135.0, 150.0), (155.0, 160.0)];
    let saved = TitledSegments { segments: cut.iter().map(|&(s, e)| seg(s, e)).collect(), title: "Feed".into() };

    highlights::approve(dir.path(), ID, 0.0, &id, Status::Suggested, &saved, &[], |req: &ClipRequest| {
        std::fs::write(req.out, "clip").unwrap();
        Ok(())
    })
    .unwrap();

    let kept = highlights::load(dir.path(), ID, 0.0).unwrap().records.remove(0);
    assert_eq!(kept.status, Status::Kept);
    assert_eq!(kept.segments, saved.segments);
}
