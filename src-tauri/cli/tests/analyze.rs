mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv};
use steamreplay_core::media::laughter::sounds::Damage;

#[test]
fn a_warmed_up_recording_reports_every_step_cached_without_ffmpeg_or_a_model() {
    let t = TestEnv::with_recordings();
    t.place_caches(MAIN_ID, true, true);
    t.place_sounds(MAIN_ID);
    t.place_transcript(MAIN_ID);
    let r = t.run(&["analyze", "--recording", MAIN_ID]).ok();
    assert_eq!(r["recording"], MAIN_ID);
    assert!(r["durationS"].as_f64().unwrap() > 3000.0, "{r}");
    for step in ["waveform", "sounds"] {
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
    t.place_sounds(MAIN_ID);
    t.place_transcript(MAIN_ID);
    t.run(&["analyze", "--recording", MAIN_ID, "--threads", "2"]).ok();
}

#[test]
fn a_failing_transcript_step_names_itself_and_keeps_the_earlier_caches() {
    let t = TestEnv::with_recordings();
    t.hide_asr_models();
    let (waveform, laughter) = t.place_caches(MAIN_ID, true, true);
    let sounds = t.place_sounds(MAIN_ID);
    let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("transcript: "), "{e}");
    assert_eq!(e["kind"], "model", "{e}");
    assert!(e["message"].as_str().unwrap().contains("pnpm fetch-asr-model"), "{e}");
    assert!(waveform.is_file() && laughter.is_file() && sounds.is_file());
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
    t.place_sounds(MAIN_ID);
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
fn without_a_sounds_file_the_sounds_step_runs_and_fails_with_a_prefix_keeping_the_waveform_cache() {
    let t = TestEnv::with_recordings();
    t.hide_models();
    let (waveform, laughter) = t.place_caches(MAIN_ID, true, true);
    let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("sounds: "), "{e}");
    assert_eq!(e["kind"], "model", "{e}");
    assert!(waveform.is_file() && laughter.is_file());
}

#[test]
fn without_a_laughter_file_the_sounds_step_runs_too() {
    let t = TestEnv::with_recordings();
    t.hide_models();
    t.place_caches(MAIN_ID, true, false);
    t.place_sounds(MAIN_ID);
    let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("sounds: "), "{e}");
    assert_eq!(e["kind"], "model", "{e}");
}

#[test]
fn a_stale_broken_or_older_sounds_file_counts_as_missing() {
    for (delta, damage) in
        [(0, Some(Damage::OtherModel)), (0, Some(Damage::OtherClassGroups)), (0, Some(Damage::Truncated)), (-1, None)]
    {
        let t = TestEnv::with_recordings();
        t.hide_models();
        t.place_caches(MAIN_ID, true, true);
        t.place_sounds_as(MAIN_ID, delta, damage);
        let e = t.run(&["analyze", "--recording", MAIN_ID]).err(1);
        assert!(e["message"].as_str().unwrap().starts_with("sounds: "), "{damage:?} {delta}: {e}");
        assert_eq!(e["kind"], "model", "{e}");
    }
}

/// Opt-in, needs the mn10 model, ffmpeg and a real recording:
/// `STEAMREPLAY_SESSION_DIR=<…/gamerecordings/video/bg_…> cargo test --release -p steamreplay-cli --test analyze -- --ignored --nocapture`
#[test]
#[ignore]
fn a_real_recording_gets_laughter_and_sounds_files_of_one_length() {
    use steamreplay_core::media::laughter;
    let Some(dir) = common::real_recording() else { return };
    let t = TestEnv::with_recordings_root(dir.ancestors().nth(2).unwrap());
    let id = t.id_of(&dir);
    t.hide_asr_models();
    // The transcript step fails without the ASR models; the sounds step before it must succeed.
    let e = t.run(&["analyze", "--recording", &id]).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("transcript: "), "{e}");
    let only_file = |sub: &str| {
        let files: Vec<_> = t.env.cache_root.join(sub).read_dir().unwrap().flatten().collect();
        assert_eq!(files.len(), 1, "{sub}");
        files[0].path()
    };
    let laugh = laughter::load(&only_file("laughter")).expect("laughter file");
    let s = laughter::sounds::load(&only_file("sounds")).expect("sounds file");
    assert!(!laugh.is_empty());
    assert_eq!((s.shout.len(), s.crash.len()), (laugh.len(), laugh.len()));
}
