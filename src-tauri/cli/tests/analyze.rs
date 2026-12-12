mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv};

#[test]
fn a_warmed_up_recording_reports_every_step_cached_without_ffmpeg_or_a_model() {
    let t = TestEnv::with_recordings();
    t.place_caches(MAIN_ID, true, true);
    t.place_transcript(MAIN_ID);
    let r = t.run(&["analyze", "--recording", MAIN_ID]).ok();
    assert_eq!(r["recording"], MAIN_ID);
    assert!(r["durationS"].as_f64().unwrap() > 3000.0, "{r}");
    for step in ["waveform", "laughter"] {
        assert_eq!(r["steps"][step]["cached"], true, "{r}");
        assert!(r["steps"][step]["seconds"].is_number(), "{r}");
    }
    assert_eq!(r["steps"]["transcript"]["cached"], true, "{r}");
    assert_eq!(r["steps"]["transcript"]["words"], 8, "{r}");
    assert_eq!(r["steps"]["transcript"]["speechS"], 16.0, "{r}");
}

#[test]
fn analyze_accepts_a_thread_count() {
    let t = TestEnv::with_recordings();
    t.place_caches(MAIN_ID, true, true);
    t.place_transcript(MAIN_ID);
    t.run(&["analyze", "--recording", MAIN_ID, "--threads", "2"]).ok();
}

#[test]
fn a_failing_transcript_step_names_itself_and_keeps_the_earlier_caches() {
    let t = TestEnv::with_recordings();
    t.hide_asr_models();
    let (waveform, laughter) = t.place_caches(MAIN_ID, true, true);
    let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("transcript: "), "{e}");
    assert_eq!(e["kind"], "model", "{e}");
    assert!(e["message"].as_str().unwrap().contains("pnpm fetch-asr-model"), "{e}");
    assert!(waveform.is_file() && laughter.is_file());
}

#[test]
fn zero_threads_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["analyze", "--recording", MAIN_ID, "--threads", "0"]).err(2);
    assert_eq!(e["kind"], "usage", "{e}");
}

#[test]
fn the_duration_is_rounded_to_a_hundredth_of_a_second() {
    let t = TestEnv::with_recordings();
    t.set_segment_duration(MAIN_ID, "3333333");
    t.place_caches(MAIN_ID, true, true);
    t.place_transcript(MAIN_ID);
    let d = t.run(&["analyze", "--recording", MAIN_ID]).ok()["durationS"].as_f64().unwrap();
    assert_eq!(d, 4133.33, "1240 segments of 3.333333 s");
}

#[test]
fn an_unknown_recording_is_not_found() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["analyze", "--recording", "custom/bg/nope"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
}

#[test]
fn a_recording_without_chunks_fails_clearly() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["analyze", "--recording", EMPTY_ID]).err(1);
    assert!(e["message"].as_str().unwrap().contains("no chunks"), "{e}");
}

#[test]
fn a_failing_waveform_step_names_itself() {
    // The fake chunks are not audio, so this fails whether or not ffmpeg is installed.
    let t = TestEnv::with_recordings();
    let e = t.run(&["analyze", "--recording", CLIP_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("waveform: "), "{e}");
}

#[test]
fn a_failing_laughter_step_names_itself_and_keeps_the_waveform_cache() {
    let t = TestEnv::with_recordings();
    let (waveform, laughter) = t.place_caches(MAIN_ID, true, false);
    let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("laughter: "), "{e}");
    assert!(["model", "ffmpeg"].contains(&e["kind"].as_str().unwrap()), "{e}");
    assert!(waveform.is_file());
    assert!(!laughter.exists());
}
