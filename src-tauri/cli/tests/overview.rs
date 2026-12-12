mod common;

use common::{CLIP_ID, MAIN_ID, TestEnv};
use serde_json::{Value, json};

fn overview(r: &Value) -> String {
    std::fs::read_to_string(r["overview"].as_str().expect("overview path in the reply")).unwrap()
}

/// The overview's minute rows (lines with a `laugh` band).
fn rows(text: &str) -> Vec<&str> {
    text.lines().filter(|l| l.contains("  laugh ")).collect()
}

/// The overview's row of the minute starting at `label`.
fn row<'a>(text: &'a str, label: &str) -> &'a str {
    let prefix = format!("{label}  laugh ");
    rows(text).into_iter().find(|l| l.starts_with(&prefix)).unwrap_or_else(|| panic!("no row {label}:\n{text}"))
}

/// What follows a row's talk band: its flags.
fn flags(row: &str) -> &str {
    let after = row.split("  talk ").nth(1).expect("talk band");
    after.split_once("  ").map_or("", |(_, f)| f.trim())
}

fn record(id: &str, status: &str, start_s: f64, end_s: f64) -> Value {
    json!({
        "id": id, "recording": MAIN_ID, "startS": start_s, "endS": end_s, "kind": "funny",
        "title": "Titel", "reason": "Grund", "rank": 3, "status": status, "model": "opus",
        "createdAt": "2026-10-16T10:00:00+02:00"
    })
}

fn write_records(t: &TestEnv, records: &[Value]) {
    let dir = t.env.data_dir.join("highlights");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("{}.highlights.json", MAIN_ID.replace('/', "__")));
    std::fs::write(file, json!({"version": 1, "records": records, "runs": []}).to_string()).unwrap();
}

#[test]
fn context_returns_the_overview_path_also_with_page_and_the_file_exists() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let path = std::path::PathBuf::from(r["overview"].as_str().unwrap());
    assert!(path.is_file());
    assert!(path.starts_with(t.env.cache_root.join("context")) && path.ends_with("overview.txt"));
    let one = t.run(&["context", "--recording", MAIN_ID, "--page", "2"]).ok();
    assert_eq!(one["overview"], r["overview"]);
    assert!(!overview(&one).contains('\r'), "\\n line endings");
}

#[test]
fn the_header_names_game_app_id_start_length_pages_and_record_counts() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
    write_records(
        &t,
        &[
            record("h1", "suggested", 10.0, 20.0),
            record("h2", "kept", 30.0, 40.0),
            record("h3", "ignored", 50.0, 60.0),
            record("h4", "ignored", 70.0, 80.0),
        ],
    );
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    let head: Vec<&str> = text.lines().take(8).collect();
    for want in [
        format!("Recording {MAIN_ID}").as_str(),
        "Game: App 1445790",
        "Steam app id: 1445790",
        "Started: 2026-10-15T21:01:20",
        "Length: 1:02:00",
        "Pages: 2 (1: 0:00–30:00, 2: 30:00–1:02:00)",
        "Records: 1 suggested, 1 kept, 2 ignored",
    ] {
        assert!(head.contains(&want), "{want:?} missing in:\n{text}");
    }
    assert!(text.contains("Legend:") && text.contains("percentile band"), "{text}");
}

#[test]
fn every_record_of_every_status_is_listed_as_on_the_pages() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
    write_records(
        &t,
        &[
            record("h1", "suggested", 10.0, 20.0),
            record("h2", "kept", 2000.0, 2010.0),
            record("h3", "ignored", 50.0, 60.0),
        ],
    );
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    for line in [
        "[0:10–0:20] ~record h1 suggested funny \"Titel\"",
        "[0:50–1:00] ~record h3 ignored funny \"Titel\"",
        "[33:20–33:30] ~record h2 kept funny \"Titel\"",
    ] {
        assert!(text.lines().any(|l| l == line), "{line:?} missing in:\n{text}");
    }
}

#[test]
fn one_row_per_minute_with_a_digit_per_bin_from_the_percentile_band() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID); // words start at 0, 2, 10, 12, 20, 22, 30 and 32 s
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[755] = 0.29; // bin 75 (12:30–12:40), the recording's top one of 372
    for s in 1200..1210 {
        c.crash[s] = 0.3; // bin 120 (20:00–20:10)
    }
    t.place_curves(MAIN_ID, &c);
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    assert_eq!(rows(&text).len(), 62, "{text}");
    // Bins 0 to 3 hold two words each: above 368 of 372 bins.
    assert!(row(&text, "0:00").starts_with("0:00  laugh 000000  shout 000000  crash 000000  loud 000000  talk 999900"));
    assert!(row(&text, "12:00").starts_with("12:00  laugh 000900  shout 000000  crash 000000"));
    assert!(row(&text, "20:00").starts_with("20:00  laugh 000000  shout 000000  crash 900000"));
    assert!(row(&text, "1:01:00").contains("  talk 000000"), "{text}");
}

#[test]
fn a_last_partial_minute_has_fewer_digits() {
    let t = TestEnv::with_recordings();
    t.place_transcript(CLIP_ID);
    t.place_quiet(CLIP_ID);
    let text = overview(&t.run(&["context", "--recording", CLIP_ID]).ok());
    // 6 s: one bin.
    assert!(row(&text, "0:00").starts_with("0:00  laugh 0  shout 0  crash 0  loud 0  talk "), "{text}");
    assert_eq!(rows(&text).len(), 1);
}

#[test]
fn missing_footage_is_a_dash_per_bin_in_every_band() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
    // Chunks 301–360 (15:00–18:00) are gone.
    let dir = t.recordings_root().join("video/bg_1445790_20261015_210120");
    for n in 301..=360 {
        for stream in [0, 1] {
            std::fs::remove_file(dir.join(format!("chunk-stream{stream}-{n:05}.m4s"))).unwrap();
        }
    }
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    for minute in ["15:00", "16:00", "17:00"] {
        let r = row(&text, minute);
        let want = format!("{minute}  laugh ------  shout ------  crash ------  loud ------  talk ------");
        assert!(r.starts_with(&want), "{r}");
    }
    assert!(!row(&text, "14:00").contains('-'));
    assert!(!row(&text, "18:00").contains('-'));
}

#[test]
fn flags_mark_markers_speech_gaps_and_records_in_exactly_their_minutes() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID); // last word at 32 s: a speech gap from there to the end
    t.place_quiet(MAIN_ID);
    write_records(&t, &[record("h1", "kept", 1790.0, 1835.0)]);
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    // The fake timeline's user markers fall at 38:04 and 44:52.
    let flagged: Vec<(&str, &str)> = rows(&text)
        .into_iter()
        .map(|r| (r.split("  ").next().unwrap(), flags(r)))
        .filter(|(_, f)| !f.is_empty())
        .collect();
    assert_eq!(flagged, [("0:00", "G"), ("29:00", "R"), ("38:00", "M"), ("44:00", "M")], "{text}");
}

#[test]
fn flags_combine_in_one_minute_in_the_order_m_g_r() {
    let t = TestEnv::with_recordings();
    // A word every 10 s until 38:10, then none: the speech gap starts there, as the marker (38:04)
    // and the record do, in minute 38.
    let words: Vec<(f64, String)> = (0..230).map(|i| (10.0 * f64::from(i), format!("w{i}"))).collect();
    let words: Vec<(f64, &str)> = words.iter().map(|(s, w)| (*s, w.as_str())).collect();
    t.place_words(MAIN_ID, &words);
    t.place_quiet(MAIN_ID);
    write_records(&t, &[record("h1", "kept", 2285.0, 2290.0)]);
    let text = overview(&t.run(&["context", "--recording", MAIN_ID]).ok());
    assert_eq!(flags(row(&text, "38:00")), "M G R", "{text}");
}
