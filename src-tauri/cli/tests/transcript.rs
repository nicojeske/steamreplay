mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv};

fn texts(r: &serde_json::Value) -> Vec<String> {
    r["transcript"]["segments"].as_array().unwrap().iter().map(|s| s["text"].as_str().unwrap().to_owned()).collect()
}

#[test]
fn a_cached_transcript_is_returned_whole() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let r = t.run(&["transcript", "--recording", MAIN_ID]).ok();
    assert_eq!(r["recording"], MAIN_ID);
    assert_eq!(r["cached"], true);
    assert_eq!(r["transcript"]["model"], "6139d2fa7e1b0860");
    assert!(r["transcript"]["durationS"].as_f64().unwrap() > 3000.0, "{r}");
    assert_eq!(r["transcript"]["speechS"], 16.0);
    assert_eq!(texts(&r), ["first", "second", "third", "fourth"]);
    assert_eq!(r["transcript"]["segments"][1]["startS"], 10.0);
    assert_eq!(r["transcript"]["segments"][1]["endS"], 14.0);
    assert_eq!(r["transcript"]["segments"][1]["words"], serde_json::json!([[10.0, 12.0, "sec"], [12.0, 14.0, "ond"]]));
}

#[test]
fn a_range_keeps_exactly_the_overlapping_segments() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let r = t.run(&["transcript", "--recording", MAIN_ID, "--from", "12", "--to", "22"]).ok();
    assert_eq!(texts(&r), ["second", "third"]);
    assert_eq!(r["cached"], true);
    let r = t.run(&["transcript", "--recording", MAIN_ID, "--from", "5", "--to", "8"]).ok();
    assert!(texts(&r).is_empty());
}

#[test]
fn a_bad_range_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    for (from, to) in [("10", "10"), ("20", "10"), ("-1", "10"), ("0", "999999"), ("999999", "9999999")] {
        let e = t.run(&["transcript", "--recording", MAIN_ID, "--from", from, "--to", to]).err(2);
        assert_eq!(e["kind"], "usage", "{from}..{to} {e}");
    }
}

#[test]
fn an_unknown_recording_is_not_found_and_a_pruned_one_fails_clearly() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["transcript", "--recording", "custom/bg/nope"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
    let e = t.run(&["transcript", "--recording", EMPTY_ID]).err(1);
    assert!(e["message"].as_str().unwrap().contains("no chunks"), "{e}");
}

#[test]
fn without_a_cache_and_without_the_models_it_fails_with_a_model_error() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["transcript", "--recording", CLIP_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
    assert!(e["message"].as_str().unwrap().contains("pnpm fetch-asr-model"), "{e}");
}

#[test]
fn a_stale_model_or_pipeline_version_is_not_cached() {
    for (from, to) in [
        ("\"model\":\"6139d2fa7e1b0860\"", "\"model\":\"0000000000000000\""),
        ("\"pipelineVersion\":1", "\"pipelineVersion\":0"),
    ] {
        let t = TestEnv::with_recordings();
        let path = t.place_transcript(MAIN_ID);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(from), "{text}");
        std::fs::write(&path, text.replacen(from, to, 1)).unwrap();
        let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
        assert_eq!(e["kind"], "model", "{e}");
    }
}

#[test]
fn a_broken_cache_file_counts_as_missing() {
    let t = TestEnv::with_recordings();
    let path = t.place_transcript(MAIN_ID);
    std::fs::write(&path, b"{\"pipelineVersion\":1,\"mod").unwrap();
    let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
}

#[test]
fn a_cache_for_an_older_chunk_range_is_not_used() {
    let t = TestEnv::with_recordings();
    let path = t.place_transcript(MAIN_ID);
    let older = path.with_file_name(path.file_name().unwrap().to_str().unwrap().replacen("-1240.", "-1239.", 1));
    assert_ne!(older, path, "the range is part of the file name");
    std::fs::rename(&path, &older).unwrap();
    let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
}
