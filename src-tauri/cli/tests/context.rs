mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv};
use serde_json::{Value, json};

/// The text of a written page, from the path the reply gives.
fn read(page: &Value) -> String {
    std::fs::read_to_string(page["path"].as_str().unwrap()).unwrap()
}

/// Warm caches for recording `id`: four short lines of transcript (0–34 s) and quiet curves.
fn warm(t: &TestEnv, id: &str) {
    t.place_transcript(id);
    t.place_quiet(id);
}

#[test]
fn context_writes_every_page_and_returns_their_paths_ranges_and_line_counts() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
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
    // Four transcript lines and the speech gap after them; page 2 has the two markers.
    assert_eq!(pages[0]["lines"], 5, "{r}");
    assert_eq!(pages[1]["lines"], 2, "{r}");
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
        warm(&t, MAIN_ID);
        let r = t.run(&["context", "--recording", MAIN_ID]).ok();
        assert_eq!(ranges(&r), want, "{r}");
        let last = r["pages"].as_array().unwrap().last().unwrap();
        assert!(read(last).contains(&format!("Page {n} of {n}", n = want.len())));
    }
}

#[test]
fn a_recording_shorter_than_five_minutes_is_one_page() {
    let t = TestEnv::with_recordings();
    warm(&t, CLIP_ID);
    let r = t.run(&["context", "--recording", CLIP_ID]).ok();
    assert_eq!(ranges(&r), [(0.0, 6.0)], "{r}");
}

/// The timed lines of a page (those starting with `[`), header and legend left out.
fn timed(text: &str) -> Vec<&str> {
    text.lines().filter(|l| l.starts_with('[')).collect()
}

/// The transcript and record lines of a page, event lines left out.
fn said_and_records(text: &str) -> Vec<&str> {
    timed(text).into_iter().filter(|l| !l.contains("] ~") || l.contains("] ~record")).collect()
}

#[test]
fn words_split_into_lines_at_a_pause_over_two_seconds_and_at_ten_seconds() {
    let t = TestEnv::with_recordings();
    let mut words: Vec<(f64, String)> = vec![
        (100.0, "a".into()),
        (101.0, "b".into()),
        (103.0, "c".into()), // a 2 s pause keeps the line
        (105.5, "d".into()), // a 2.5 s pause starts a new one
    ];
    // Talk without pauses from 200 s, a word every 1.5 s: the line ends once it spans 10 s.
    words.extend((0..25).map(|i| (200.0 + 1.5 * f64::from(i), format!("w{i}"))));
    words.push((3725.4, "late".into())); // past the end of page 1, and past an hour
    // Given out of order: lines follow start times, never the order in the file.
    words.swap(0, 2);
    let words: Vec<(f64, &str)> = words.iter().map(|(s, w)| (*s, w.as_str())).collect();
    t.place_words(MAIN_ID, &words);
    t.place_quiet(MAIN_ID);

    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let pages = r["pages"].as_array().unwrap();
    let first = read(&pages[0]);
    let w = |range: std::ops::Range<i32>| range.map(|i| format!("w{i}")).collect::<Vec<_>>().join(" ");
    assert_eq!(
        said_and_records(&first),
        [
            "[1:40] a b c".to_owned(),
            "[1:45] d".to_owned(),
            format!("[3:20] {}", w(0..7)),
            format!("[3:30] {}", w(7..14)),
            format!("[3:41] {}", w(14..21)),
            format!("[3:51] {}", w(21..25)),
        ],
        "{first}"
    );
    assert_eq!(said_and_records(&read(&pages[1])), ["[1:02:05] late"]);
}

fn suggest(t: &TestEnv, batch: Value) {
    t.run_with_stdin(&["highlights", "suggest", "--recording", MAIN_ID, "--model", "opus-test"], &batch.to_string())
        .ok();
}

#[test]
fn records_are_marked_lines_on_the_page_where_they_start_and_new_ones_show_on_the_next_call() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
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
        said_and_records(&read(&pages[0])),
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
    assert!(said_and_records(&read(&pages[1])).is_empty());

    suggest(&t, json!([{"startS": 3700.0, "endS": 3710.0, "kind": "hype", "title": "Late", "reason": "r", "rank": 1}]));
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(said_and_records(&read(&r["pages"][1])), ["[1:01:40–1:01:50] ~record h3 suggested hype \"Late\""]);
}

#[test]
fn one_page_is_rewritten_and_listed_alone() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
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
    warm(&t, MAIN_ID);
    for page in ["0", "3"] {
        let e = t.run(&["context", "--recording", MAIN_ID, "--page", page]).err(2);
        assert_eq!(e["kind"], "usage", "--page {page}: {e}");
    }
}

#[test]
fn pages_left_from_a_longer_layout_are_removed() {
    let t = TestEnv::with_recordings();
    t.set_segment_duration(MAIN_ID, "3387097");
    warm(&t, MAIN_ID);
    let long = t.run(&["context", "--recording", MAIN_ID]).ok();
    let third = std::path::PathBuf::from(long["pages"][2]["path"].as_str().unwrap());
    assert!(third.is_file());

    // Steam prunes the recording's end: 1000 chunks of 3.387 s are 56 min, two pages.
    t.remove_chunks(1001..=1240);
    warm(&t, MAIN_ID);
    let short = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(short["pages"].as_array().unwrap().len(), 2, "{short}");
    assert!(!third.exists(), "page 3 is gone");
    let names: Vec<String> = std::fs::read_dir(third.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names.len(), 3, "two pages and the overview: {names:?}");
}

#[test]
fn an_unknown_recording_is_not_found_and_one_without_chunks_is_invalid() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["context", "--recording", "custom/bg/nope"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
    let e = t.run(&["context", "--recording", EMPTY_ID]).err(1);
    assert_eq!(e["kind"], "invalid", "{e}");
}

/// The marked lines of every listed page that start with `~<what>`, in page order.
fn events(r: &Value, what: &str) -> Vec<String> {
    let mark = format!("] ~{what}");
    let pages = r["pages"].as_array().unwrap();
    pages
        .iter()
        .flat_map(|p| timed(&read(p)).into_iter().filter(|l| l.contains(&mark)).map(str::to_owned).collect::<Vec<_>>())
        .collect()
}

#[test]
fn the_top_laugh_run_is_one_event_line_at_its_peak_with_percentile_raw_value_and_length() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    // Bins 75 and 76 (12:30–12:50) are the top two of 372; the peak is at 12:35.
    for (s, v) in [(752, 0.1), (755, 0.29), (758, 0.2), (763, 0.05)] {
        c.laugh[s] = v;
    }
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    // 371 of 372 bins are below the peak's bin.
    assert_eq!(events(&r, "laugh"), ["[12:35] ~laugh p99.7 (0.290) 20s"]);
}

#[test]
fn a_top_bin_below_the_floor_gives_no_event_line() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[755] = 0.009; // the recording's top laugh bin, under the 0.01 floor
    c.shout[100] = 0.004; // under 0.005
    c.crash[200] = 0.019; // under 0.02
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    for what in ["laugh", "shout", "crash"] {
        assert_eq!(events(&r, what), Vec::<String>::new(), "{what}");
    }
}

#[test]
fn shout_crash_and_loudness_events_appear_where_crafted() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.shout[2000] = 0.03; // 33:20
    c.crash[3001] = 0.12; // 50:01
    c.crash[3011] = 0.1;
    // Two seconds 20 dB over the steady level from 8:20: excess 19.75 dB over the median's
    // 0.5 dB bucket; 2 s over the threshold plus 1.5 s padding on each side.
    c.level_db[500] = common::QUIET_DB + 20.0;
    c.level_db[501] = common::QUIET_DB + 20.0;
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(events(&r, "shout"), ["[33:20] ~shout p99.7 (0.030) 10s"]);
    // Two top bins in a row (one below the other) make one 20 s stretch.
    assert_eq!(events(&r, "crash"), ["[50:01] ~crash p99.7 (0.120) 20s"]);
    // 371 of 372 bins are below bin 50's.
    assert_eq!(events(&r, "loud"), ["[8:20] ~loud p99.7 +20 dB 10s"]);
}

#[test]
fn only_the_top_one_percent_of_loudness_bins_gives_loud_lines() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    // Six spikes the spike detector would each report: five at +15 dB, far apart, in bins 10,
    // 60, 110, 160 and 210, and one at +30 dB at 30:05 (bin 180).
    for s in [100, 600, 1100, 1600, 2100] {
        c.level_db[s] = common::QUIET_DB + 15.0;
    }
    c.level_db[1805] = common::QUIET_DB + 30.0;
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    // The +15 dB bins have 366 of 372 below them (p98.4): not top 1 %.
    assert_eq!(events(&r, "loud"), ["[30:05] ~loud p99.7 +30 dB 10s"]);
}

#[test]
fn a_steady_level_gives_no_loud_line() {
    // Every bin ties for the highest, but none rises over the 10 dB floor.
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(events(&r, "loud"), Vec::<String>::new());
}

#[test]
fn markers_inside_the_video_are_marker_lines() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    // The fake timeline's two untitled user markers inside the 62 min (2291.279 s and 2699.71 s
    // on a timeline that starts 7 s before the recording); the others fall after its end.
    assert_eq!(events(&r, "marker"), ["[38:04] ~marker usermarker", "[44:52] ~marker usermarker"]);
}

#[test]
fn a_pause_of_thirty_seconds_or_more_between_word_starts_is_a_no_speech_line() {
    let t = TestEnv::with_recordings();
    // From the start to the first word: 10 s. Then 40 s, 20 s, 30 s, and 32 s to the end.
    let mut words = vec![(10.0, "a"), (50.0, "b"), (70.0, "c"), (100.0, "d")];
    // Talk every 20 s up to the last word.
    let fill: Vec<(f64, String)> = (0..179).map(|i| (120.0 + 20.0 * f64::from(i), format!("w{i}"))).collect();
    words.extend(fill.iter().map(|(s, w)| (*s, w.as_str())));
    words.push((3688.0, "end"));
    t.place_words(MAIN_ID, &words);
    t.place_quiet(MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(events(&r, "no speech"), ["[0:10] ~no speech 40s", "[1:10] ~no speech 30s", "[1:01:28] ~no speech 32s"]);
}

#[test]
fn missing_footage_is_a_line_is_left_out_of_the_percentiles_and_splits_speech_gaps() {
    let t = TestEnv::with_recordings();
    // Chunks 301–360 (15:00–18:00) are gone.
    t.remove_chunks(301..=360);
    let mut words: Vec<(f64, String)> = (0..372).map(|i| (10.0 * f64::from(i), format!("w{i}"))).collect();
    // No word from 14:10 to 18:20: 50 s before the hole, 20 s after it.
    words.retain(|(s, _)| *s <= 850.0 || *s >= 1100.0);
    let words: Vec<(f64, &str)> = words.iter().map(|(s, w)| (*s, w.as_str())).collect();
    t.place_words(MAIN_ID, &words);
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[755] = 0.29;
    // Inside the hole: louder laughs than any in the footage, as a model might give for silence.
    c.laugh[900..1080].fill(0.5);
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(events(&r, "no footage"), ["[15:00] ~no footage 3:00"]);
    // 354 bins of footage; 353 below the peak's (were the hole's 18 bins counted, it would not be top 1 %).
    assert_eq!(events(&r, "laugh"), ["[12:35] ~laugh p99.7 (0.290) 10s"]);
    assert_eq!(events(&r, "no speech"), ["[14:10] ~no speech 50s"]);
}

#[test]
fn without_a_sounds_cache_it_runs_the_audio_model_first() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_caches(MAIN_ID, true, true);
    t.hide_models();
    let e = t.run(&["context", "--recording", MAIN_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
    assert!(!t.env.cache_root.join("context").exists(), "no pages without sounds");
}

#[test]
fn with_warm_caches_it_needs_neither_ffmpeg_nor_a_model() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    t.hide_models();
    t.hide_asr_models();
    t.set_setting("ffmpegDir", Value::String(t.scratch().join("no-ffmpeg").to_string_lossy().into_owned()));
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(r["pages"].as_array().unwrap().len(), 2, "{r}");
}

#[test]
fn the_legend_explains_event_lines() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let page = read(&r["pages"][0]);
    for needle in [
        "relative to this recording",
        "raw probability",
        "~loud p99.4 +14 dB 10s",
        "at least 10 dB",
        "~marker",
        "~no speech",
        "~no footage",
    ] {
        assert!(page.contains(needle), "{needle:?} missing in the legend:\n{page}");
    }
}

#[test]
fn without_a_transcript_cache_it_transcribes_first() {
    let t = TestEnv::with_recordings();
    t.place_quiet(MAIN_ID);
    t.hide_asr_models();
    let e = t.run(&["context", "--recording", MAIN_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
    assert!(!t.env.cache_root.join("context").exists(), "no pages without a transcript");
}

#[test]
fn a_short_recordings_highest_laugh_bin_is_an_event_though_it_is_below_p99() {
    let t = TestEnv::with_recordings();
    // 200 chunks of 3 s: 10 min, 60 bins, so no bin reaches the 99th percentile.
    t.remove_chunks(201..=1240);
    t.place_transcript(MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[300] = 0.29;
    c.shout[100] = 0.004; // the highest shout bin, but under the floor
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(r["durationS"], 600.0);
    // 59 of 60 bins are below the peak's bin.
    assert_eq!(events(&r, "laugh"), ["[5:00] ~laugh p98.3 (0.290) 10s"]);
    assert_eq!(events(&r, "shout"), Vec::<String>::new());
}

#[test]
fn a_short_recordings_loudest_bin_is_a_loud_line_though_it_is_below_p99() {
    let t = TestEnv::with_recordings();
    t.remove_chunks(201..=1240); // 10 min, 60 bins
    t.place_transcript(MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.level_db[300] = common::QUIET_DB + 20.0;
    t.place_curves(MAIN_ID, &c);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(events(&r, "loud"), ["[5:00] ~loud p98.3 +20 dB 10s"]);
}

#[test]
fn line_breaks_in_words_and_titles_are_written_as_spaces() {
    let t = TestEnv::with_recordings();
    t.place_words(MAIN_ID, &[(10.0, "two\nlines"), (11.0, "and\r\nmore")]);
    t.place_quiet(MAIN_ID);
    suggest(&t, json!([{"startS": 20.0, "endS": 30.0, "kind": "fail", "title": "A\nB\rC", "reason": "r", "rank": 3}]));
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let page = read(&r["pages"][0]);
    assert_eq!(
        said_and_records(&page),
        ["[0:10] two lines and  more", "[0:20–0:30] ~record h1 suggested fail \"A B C\""],
        "{page}"
    );
}

/// Opt-in, needs the mn10 and ASR models, ffmpeg and a real recording:
/// `STEAMREPLAY_SESSION_DIR=<…/gamerecordings/video/bg_…> cargo test --release -p steamreplay-cli --test context -- --ignored --nocapture`
#[test]
#[ignore]
fn a_real_recording_goes_from_analyze_through_context_to_frames() {
    let Some(dir) = common::real_recording() else { return };
    let t = TestEnv::with_recordings_root(dir.ancestors().nth(2).unwrap());
    let id = t.id_of(&dir);
    t.run(&["analyze", "--recording", &id]).ok();
    let r = t.run(&["context", "--recording", &id]).ok();
    let length = r["durationS"].as_f64().unwrap();
    assert!(std::path::Path::new(r["overview"].as_str().unwrap()).is_file(), "{r}");
    let pages = r["pages"].as_array().unwrap();
    assert!(!pages.is_empty());
    let mut end = 0.0;
    for p in pages {
        assert!(std::path::Path::new(p["path"].as_str().unwrap()).is_file(), "{p}");
        assert_eq!(p["fromS"].as_f64().unwrap(), end, "pages follow one another: {r}");
        end = p["toS"].as_f64().unwrap();
    }
    assert_eq!(end, length, "the pages cover the whole recording");
    let at = (length / 2.0).to_string();
    let f = t.run(&["frames", "--recording", &id, "--at", &at]).ok();
    assert!(std::path::Path::new(f["path"].as_str().unwrap()).is_file(), "{f}");
}

#[test]
fn a_leftover_overview_temp_file_is_cleaned_up() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let dir = std::path::PathBuf::from(r["overview"].as_str().unwrap()).parent().unwrap().to_owned();
    std::fs::write(dir.join("overview.tmp"), "x").unwrap();
    t.run(&["context", "--recording", MAIN_ID]).ok();
    assert!(!dir.join("overview.tmp").exists());
}

#[test]
fn a_record_with_segments_shows_each_on_its_line_where_its_first_segment_starts() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    suggest(
        &t,
        json!([{
            "segments": [{"startS": 10.0, "endS": 25.5}, {"startS": 70.0, "endS": 100.0}],
            "kind": "funny", "title": "Setup und Pointe", "reason": "r", "rank": 3
        }]),
    );
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let page = read(&r["pages"][0]);
    let lines = said_and_records(&page);
    assert!(lines.contains(&"[0:10–0:25 + 1:10–1:40] ~record h1 suggested funny \"Setup und Pointe\""), "{lines:?}");
    let overview = std::fs::read_to_string(r["overview"].as_str().unwrap()).unwrap();
    assert!(overview.contains("[0:10–0:25 + 1:10–1:40] ~record h1 suggested funny"), "{overview}");
}

#[test]
fn running_gags_show_on_the_page_of_their_first_member_and_in_the_overview() {
    let t = TestEnv::with_recordings();
    warm(&t, MAIN_ID);
    suggest(
        &t,
        json!([
            {"startS": 10.0, "endS": 25.0, "kind": "funny", "title": "Eins", "reason": "r", "rank": 3},
            {"startS": 70.0, "endS": 100.0, "kind": "funny", "title": "Zwei", "reason": "r", "rank": 3}
        ]),
    );
    t.run_with_stdin(
        &["highlights", "suggest", "--recording", MAIN_ID, "--model", "m", "--done"],
        &json!({"gags": [{"title": "Nico vs. Claw", "reason": "r", "members": ["h1", "h2"]}]}).to_string(),
    )
    .ok();
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let line = "[0:10–1:40] ~gag g1 \"Nico vs. Claw\" members h1 h2";
    let page = read(&r["pages"][0]);
    assert!(page.lines().any(|l| l == line), "{page}");
    let overview = std::fs::read_to_string(r["overview"].as_str().unwrap()).unwrap();
    assert!(overview.lines().any(|l| l == line), "{overview}");
}

/// Places a Speaker guess cache for MAIN_ID's placed transcript: `(line start, line end, name)`.
fn place_guesses(t: &TestEnv, lines: &[(f64, f64, Option<&str>)]) {
    use steamreplay_core::speakers::{GuessedLine, Guesses, Person};
    use steamreplay_core::{app, speakers, transcript};
    let detail = t.detail(MAIN_ID);
    let tdir = t.env.cache_root.join(app::TRANSCRIPT_CACHE_DIR);
    let transcript =
        transcript::load(&transcript::cache_path(&tdir, MAIN_ID, detail.chunks.first, detail.chunks.last)).unwrap();
    let guesses = Guesses {
        lines: lines
            .iter()
            .map(|&(start_s, end_s, name)| GuessedLine {
                start_s,
                end_s,
                guess: name.map(|n| Person { person_id: 1, tag_id: 10, name: n.into(), score: 0.5 }),
            })
            .collect(),
    };
    speakers::save(&speakers::cache_for(&t.env.cache_root, MAIN_ID, &detail.chunks), &transcript, &guesses).unwrap();
}

const GUESS_WORDS: &[(f64, &str)] = &[(100.0, "a"), (101.0, "b"), (103.0, "c"), (105.5, "d")];

#[test]
fn context_names_guessed_lines_and_leaves_the_rest_and_the_overview_as_they_are() {
    let plain = TestEnv::with_recordings();
    plain.place_words(MAIN_ID, GUESS_WORDS);
    plain.place_quiet(MAIN_ID);
    let r = plain.run(&["context", "--recording", MAIN_ID]).ok();
    let before = read(&r["pages"].as_array().unwrap()[0]);
    let overview_before = std::fs::read_to_string(r["overview"].as_str().unwrap()).unwrap();

    let t = TestEnv::with_recordings();
    t.place_words(MAIN_ID, GUESS_WORDS);
    t.place_quiet(MAIN_ID);
    place_guesses(&t, &[(100.0, 103.5, Some("Nico")), (105.5, 106.0, None)]);
    // Fireshare is never called: its address refuses connections, and the run still works.
    t.set_setting("fireshareUrl", json!(common::fireshare::refusing_url()));
    t.set_setting("fireshareToken", json!(common::fireshare::TOKEN));
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let after = read(&r["pages"].as_array().unwrap()[0]);
    assert_eq!(said_and_records(&after), ["[1:40] Nico: a b c", "[1:45] d"], "{after}");
    let sentence = "Names before a line's text (Nico: …) are voice guesses from Fireshare; they can be wrong and are often missing.";
    assert!(after.contains(sentence), "{after}");
    // Apart from the sentence and the name, the page is today's page, event lines included.
    let stripped: String = after.lines().filter(|l| !l.contains("voice guesses")).map(|l| format!("{l}\n")).collect();
    assert_eq!(stripped.replace("Nico: ", ""), before);
    let overview = std::fs::read_to_string(r["overview"].as_str().unwrap()).unwrap();
    assert_eq!(overview, overview_before);
}

#[test]
fn without_a_cache_the_pages_are_byte_identical_to_before() {
    let t = TestEnv::with_recordings();
    t.place_words(MAIN_ID, GUESS_WORDS);
    t.place_quiet(MAIN_ID);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    let page = read(&r["pages"].as_array().unwrap()[0]);
    assert!(!page.contains("voice guesses"), "{page}");
    assert_eq!(said_and_records(&page), ["[1:40] a b c", "[1:45] d"], "{page}");
}

#[test]
fn a_cache_that_names_no_line_leaves_the_pages_byte_identical_to_before() {
    let plain = TestEnv::with_recordings();
    plain.place_words(MAIN_ID, GUESS_WORDS);
    plain.place_quiet(MAIN_ID);
    let r = plain.run(&["context", "--recording", MAIN_ID]).ok();
    let before = read(&r["pages"].as_array().unwrap()[0]);

    let t = TestEnv::with_recordings();
    t.place_words(MAIN_ID, GUESS_WORDS);
    t.place_quiet(MAIN_ID);
    place_guesses(&t, &[(100.0, 103.5, None), (105.5, 106.0, None)]);
    let r = t.run(&["context", "--recording", MAIN_ID]).ok();
    assert_eq!(read(&r["pages"].as_array().unwrap()[0]), before);
}
