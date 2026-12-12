mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv};
use serde_json::{Value, json};

/// The text of a written page, from the path the reply gives.
fn read(page: &Value) -> String {
    std::fs::read_to_string(page["path"].as_str().unwrap()).unwrap()
}

#[test]
fn context_writes_every_page_and_returns_their_paths_ranges_and_line_counts() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(r["recording"], MAIN_ID);
    assert_eq!(r["durationS"], 3720.0, "1240 chunks of 3 s");
    let pages = r["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 2, "{r}");
    assert_eq!(
        (pages[0]["page"].as_u64(), pages[0]["fromS"].as_f64(), pages[0]["toS"].as_f64()),
        (Some(1), Some(0.0), Some(1800.0))
    );
    assert_eq!(
        (pages[1]["page"].as_u64(), pages[1]["fromS"].as_f64(), pages[1]["toS"].as_f64()),
        (Some(2), Some(1800.0), Some(3720.0))
    );
    assert_eq!(pages[0]["lines"], 4, "{r}");
    assert_eq!(pages[1]["lines"], 0, "{r}");
    let first = read(&pages[0]);
    for line in ["[0:00] fi rst", "[0:10] sec ond", "[0:20] thi rd", "[0:30] fou rth"] {
        assert!(first.lines().any(|l| l == line), "{line:?} missing in:\n{first}");
    }
    assert!(
        first.contains(MAIN_ID) && first.contains("Game: App 1445790"),
        "header names the recording and game:\n{first}"
    );
    assert!(first.contains("Page 1 of 2: 0:00–30:00"), "{first}");
    assert!(read(&pages[1]).contains("Page 2 of 2: 30:00–1:02:00"));
    assert!(pages[0]["path"].as_str().unwrap().starts_with(t.env.cache_root.join("context").to_str().unwrap()));
    assert!(pages[0]["path"].as_str().unwrap().ends_with("page-01.txt"));
    assert!(!first.contains('\r'), "\\n line endings");
}

/// `(fromS, toS)` of each listed page.
fn ranges(r: &Value) -> Vec<(f64, f64)> {
    let pages = r["pages"].as_array().unwrap();
    pages.iter().map(|p| (p["fromS"].as_f64().unwrap(), p["toS"].as_f64().unwrap())).collect()
}

#[test]
fn a_remainder_under_five_minutes_joins_the_previous_page() {
    // 1240 chunks: 3.048388 s each is 63 min, 3.387097 s is 70 min.
    for (micros, want) in [
        ("3048388", vec![(0.0, 1800.0), (1800.0, 3780.0)]),
        ("3387097", vec![(0.0, 1800.0), (1800.0, 3600.0), (3600.0, 4200.0)]),
    ] {
        let t = TestEnv::with_recordings();
        t.set_segment_duration(MAIN_ID, micros);
        t.place_transcript(MAIN_ID);
        let r = t.run(&["context", "--recording", MAIN_ID]).ok();
        assert_eq!(ranges(&r), want, "{r}");
        let last = r["pages"].as_array().unwrap().last().unwrap();
        assert!(read(last).contains(&format!("Page {n} of {n}", n = want.len())));
    }
}

#[test]
fn a_recording_shorter_than_five_minutes_is_one_page() {
    let t = TestEnv::with_recordings();
    t.place_transcript(CLIP_ID);
    let r = t.run(&["context", "--recording", CLIP_ID]).ok();
    assert_eq!(ranges(&r), [(0.0, 6.0)], "{r}");
}

/// The timed lines of a page (those starting with `[`), header and legend left out.
fn timed(text: &str) -> Vec<&str> {
    text.lines().filter(|l| l.starts_with('[')).collect()
}

#[test]
fn words_split_into_lines_at_a_pause_over_two_seconds_and_at_thirty_seconds() {
    let t = TestEnv::with_recordings();
    let mut words: Vec<(f64, String)> = vec![
        (100.0, "a".into()),
        (101.0, "b".into()),
        (103.0, "c".into()), // a 2 s pause keeps the line
        (105.5, "d".into()), // a 2.5 s pause starts a new one
    ];
    // Talk without pauses from 200 s, a word every 1.5 s: the line ends once it spans 30 s.
    words.extend((0..25).map(|i| (200.0 + 1.5 * f64::from(i), format!("w{i}"))));
    words.push((3725.4, "late".into())); // past the end of page 1, and past an hour
    // Given out of order: lines follow start times, never the order in the file.
    words.swap(0, 2);
    let words: Vec<(f64, &str)> = words.iter().map(|(s, w)| (*s, w.as_str())).collect();
    t.place_words(MAIN_ID, &words);

    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let pages = r["pages"].as_array().unwrap();
    let first = read(&pages[0]);
    let w = |range: std::ops::Range<i32>| range.map(|i| format!("w{i}")).collect::<Vec<_>>().join(" ");
    assert_eq!(
        timed(&first),
        [
            "[1:40] a b c".to_owned(),
            "[1:45] d".to_owned(),
            format!("[3:20] {}", w(0..20)),
            format!("[3:50] {}", w(20..25)),
        ],
        "{first}"
    );
    assert_eq!(timed(&read(&pages[1])), ["[1:02:05] late"]);
    assert_eq!((pages[0]["lines"].as_u64(), pages[1]["lines"].as_u64()), (Some(4), Some(1)));
}

fn suggest(t: &TestEnv, batch: Value) {
    t.run_with_stdin(&["highlights", "suggest", "--recording", MAIN_ID, "--model", "opus-test"], &batch.to_string())
        .ok();
}

#[test]
fn records_are_marked_lines_on_the_page_where_they_start_and_new_ones_show_on_the_next_call() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    suggest(
        &t,
        json!([
            {"startS": 10.0, "endS": 25.5, "kind": "fail", "title": "Into the river", "reason": "r", "rank": 3},
            {"startS": 1790.0, "endS": 1835.0, "kind": "funny", "title": "Across pages", "reason": "r", "rank": 2},
        ]),
    );
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let pages = r["pages"].as_array().unwrap();
    assert_eq!(
        timed(&read(&pages[0])),
        [
            "[0:00] fi rst",
            "[0:10–0:25] ~record h1 suggested fail \"Into the river\"",
            "[0:10] sec ond",
            "[0:20] thi rd",
            "[0:30] fou rth",
            "[29:50–30:35] ~record h2 suggested funny \"Across pages\"",
        ],
        "a record comes before what was said in the same second"
    );
    assert_eq!(pages[0]["lines"], 6);
    assert!(timed(&read(&pages[1])).is_empty());

    suggest(&t, json!([{"startS": 3700.0, "endS": 3710.0, "kind": "hype", "title": "Late", "reason": "r", "rank": 1}]));
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(timed(&read(&r["pages"][1])), ["[1:01:40–1:01:50] ~record h3 suggested hype \"Late\""]);
}

#[test]
fn one_page_is_rewritten_and_listed_alone() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let all = t.run(&["context", "--recording", MAIN_ID]).ok();
    suggest(&t, json!([{"startS": 10.0, "endS": 20.0, "kind": "fail", "title": "New", "reason": "r", "rank": 3}]));
    let r = t.run(&["context", "--recording", MAIN_ID, "--page", "2"]).ok();
    let pages = r["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 1, "{r}");
    assert_eq!(pages[0], all["pages"][1], "same page as before");
    assert!(!read(&all["pages"][0]).contains("~record h1"), "page 1 was not rewritten");
}

#[test]
fn a_page_out_of_range_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    for page in ["0", "3"] {
        let e = t.run(&["context", "--recording", MAIN_ID, "--page", page]).err(2);
        assert_eq!(e["kind"], "usage", "--page {page}: {e}");
    }
}

#[test]
fn pages_left_from_a_longer_layout_are_removed() {
    let t = TestEnv::with_recordings();
    t.set_segment_duration(MAIN_ID, "3387097");
    t.place_transcript(MAIN_ID);
    let long = t.run(&["context", "--recording", MAIN_ID]).ok();
    let third = std::path::PathBuf::from(long["pages"][2]["path"].as_str().unwrap());
    assert!(third.is_file());

    // Steam prunes the recording's end: 1000 chunks of 3.387 s are 56 min, two pages.
    let dir = t.recordings_root().join("video/bg_1445790_20261015_210120");
    for n in 1001..=1240 {
        for stream in [0, 1] {
            std::fs::remove_file(dir.join(format!("chunk-stream{stream}-{n:05}.m4s"))).unwrap();
        }
    }
    t.place_transcript(MAIN_ID);
    let short = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(short["pages"].as_array().unwrap().len(), 2, "{short}");
    assert!(!third.exists(), "page 3 is gone");
    let names: Vec<String> = std::fs::read_dir(third.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names.len(), 2, "{names:?}");
}

#[test]
fn an_unknown_recording_is_not_found_and_one_without_chunks_is_invalid() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["context", "--recording", "custom/bg/nope"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
    let e = t.run(&["context", "--recording", EMPTY_ID]).err(1);
    assert_eq!(e["kind"], "invalid", "{e}");
}

#[test]
fn without_a_transcript_cache_it_transcribes_first() {
    let t = TestEnv::with_recordings();
    t.hide_asr_models();
    let e = t.run(&["context", "--recording", MAIN_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
    assert!(!t.env.cache_root.join("context").exists(), "no pages without a transcript");
}
