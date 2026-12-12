mod common;

use common::{MAIN_ID, TestEnv};
use serde_json::Value;

fn scores(t: &TestEnv, from: &str, to: &str) -> Value {
    t.run(&["scores", "--recording", MAIN_ID, "--from", from, "--to", to]).ok()
}

fn warm(t: &TestEnv) {
    t.place_transcript(MAIN_ID);
    t.place_quiet(MAIN_ID);
}

#[test]
fn a_stretch_returns_per_second_raw_values_and_bin_percentiles_for_all_five_signals() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[12] = 0.5;
    c.shout[5] = 0.25;
    c.crash[27] = 0.125;
    t.place_curves(MAIN_ID, &c);
    let r = scores(&t, "10", "20");
    assert_eq!(r["recording"], MAIN_ID);
    assert_eq!((r["fromS"].as_f64(), r["toS"].as_f64(), r["hz"].as_u64()), (Some(10.0), Some(20.0), Some(1)));
    let s = &r["signals"];
    assert_eq!(s.as_object().unwrap().len(), 5, "{r}");
    let laugh = &s["laugh"];
    assert_eq!(laugh["raw"].as_array().unwrap().len(), 10);
    assert_eq!(laugh["raw"][2], 0.5);
    assert_eq!(laugh["raw"][0], 0.0);
    // Bin 1 (10-20 s) holds the only laugh: above 371 of 372 bins.
    assert_eq!(laugh["pct"][0], 99.7);
    assert_eq!(laugh["pct"][9], 99.7);
    // The shout at 5 s is outside the stretch.
    assert_eq!(s["shout"]["raw"][2], 0.0);
    assert_eq!(s["shout"]["pct"][0], 0.0);
    // The segment at 10 s has a word starting at 10 s and one at 12 s.
    assert_eq!(s["talk"]["raw"][0], 1.0);
    assert!(s["loud"]["raw"][0].is_number() && s["crash"]["pct"][0].is_number());
    let r = scores(&t, "20", "30");
    assert_eq!(r["signals"]["crash"]["raw"][7], 0.125);
}

#[test]
fn the_bins_follow_the_length_rounded_to_a_hundredth_of_a_second() {
    let t = TestEnv::with_recordings();
    // 40 chunks of 2.500003 s are 100.00012 s: 100 s, ten bins (not an eleventh for the 0.00012 s).
    t.set_segment_duration(MAIN_ID, "2500003");
    t.remove_chunks(41..=1240);
    t.place_transcript(MAIN_ID);
    let mut c = t.quiet_curves(MAIN_ID);
    c.laugh[55] = 0.5;
    t.place_curves(MAIN_ID, &c);
    let r = scores(&t, "50", "60");
    // Nine of ten bins are below the peak's.
    assert_eq!(r["signals"]["laugh"]["pct"][5], 90.0);
}

#[test]
fn seconds_in_a_missing_chunk_are_null() {
    let t = TestEnv::with_recordings();
    // Chunks 301-360 (15:00-18:00) are gone.
    t.remove_chunks(301..=360);
    warm(&t);
    let r = scores(&t, "898", "902");
    for sig in ["laugh", "shout", "crash", "loud", "talk"] {
        let (raw, pct) = (&r["signals"][sig]["raw"], &r["signals"][sig]["pct"]);
        assert_eq!(raw.as_array().unwrap().len(), 4, "{r}");
        assert!(raw[0].is_number() && raw[1].is_number(), "{sig}: {r}");
        assert!(raw[2].is_null() && raw[3].is_null(), "{sig}: {r}");
        assert!(pct[0].is_number() && pct[2].is_null() && pct[3].is_null(), "{sig}: {r}");
    }
}

#[test]
fn range_mistakes_are_usage_errors_and_an_unknown_recording_is_not_found() {
    let t = TestEnv::with_recordings();
    warm(&t);
    for (from, to) in [("20", "20"), ("30", "10"), ("-5", "10"), ("3700", "3800"), ("0", "601"), ("0.5", "600.5")] {
        let e = t.run(&["scores", "--recording", MAIN_ID, "--from", from, "--to", to]).err(2);
        assert_eq!(e["kind"], "usage", "{from}-{to}: {e}");
    }
    assert_eq!(scores(&t, "0", "600")["signals"]["laugh"]["raw"].as_array().unwrap().len(), 600);
    let e = t.run(&["scores", "--recording", "nope", "--from", "0", "--to", "10"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
}

#[test]
fn without_a_sounds_cache_it_runs_the_audio_model_first() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    t.place_caches(MAIN_ID, true, true);
    t.hide_models();
    let e = t.run(&["scores", "--recording", MAIN_ID, "--from", "0", "--to", "10"]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
}
