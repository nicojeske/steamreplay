mod common;

use common::{CLIP_ID, EMPTY_ID, MAIN_ID, TestEnv, assert_transcription_attempted};

fn texts(r: &serde_json::Value) -> Vec<String> {
    r["transcript"]["segments"].as_array().unwrap().iter().map(|s| s["text"].as_str().unwrap().to_owned()).collect()
}

#[test]
fn a_cached_transcript_is_returned_whole() {
    let t = TestEnv::with_recordings();
    t.set_segment_duration(MAIN_ID, "3333333");
    t.place_transcript(MAIN_ID);
    let r = t.run(&["transcript", "--recording", MAIN_ID]).ok();
    assert_eq!(r["recording"], MAIN_ID);
    assert_eq!(r["cached"], true);
    assert_eq!(r["transcript"]["model"], "4ff87b71bed2f2fd");
    let duration = r["transcript"]["durationS"].as_f64().unwrap();
    assert_eq!(duration, 4133.33, "1240 segments of 3.333333 s, rounded to 0.01 s");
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
    t.hide_asr_models();
    let e = t.run(&["transcript", "--recording", CLIP_ID]).err(1);
    assert_eq!(e["kind"], "model", "{e}");
    assert!(e["message"].as_str().unwrap().contains("pnpm fetch-asr-model"), "{e}");
}

#[test]
fn zero_threads_is_a_usage_error() {
    let t = TestEnv::with_recordings();
    t.place_transcript(MAIN_ID);
    let e = t.run(&["transcript", "--recording", MAIN_ID, "--threads", "0"]).err(2);
    assert_eq!(e["kind"], "usage", "{e}");
}

#[test]
fn a_stale_model_or_pipeline_version_is_not_cached() {
    for (from, to) in [
        ("\"model\":\"4ff87b71bed2f2fd\"", "\"model\":\"0000000000000000\""),
        ("\"pipelineVersion\":1", "\"pipelineVersion\":0"),
    ] {
        let t = TestEnv::with_recordings();
        let path = t.place_transcript(MAIN_ID);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(from), "{text}");
        std::fs::write(&path, text.replacen(from, to, 1)).unwrap();
        let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
        assert_transcription_attempted(&e);
    }
}

#[test]
fn a_broken_cache_file_counts_as_missing() {
    let t = TestEnv::with_recordings();
    let path = t.place_transcript(MAIN_ID);
    std::fs::write(&path, b"{\"pipelineVersion\":1,\"mod").unwrap();
    let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
    assert_transcription_attempted(&e);
}

#[test]
fn a_cache_for_an_older_chunk_range_is_not_used() {
    let t = TestEnv::with_recordings();
    let path = t.place_transcript(MAIN_ID);
    let older = path.with_file_name(path.file_name().unwrap().to_str().unwrap().replacen("-1240.", "-1239.", 1));
    assert_ne!(older, path, "the range is part of the file name");
    std::fs::rename(&path, &older).unwrap();
    let e = t.run(&["transcript", "--recording", MAIN_ID]).err(1);
    assert_transcription_attempted(&e);
}

#[test]
fn with_the_models_fake_chunks_fail_as_a_decode_error_and_nothing_is_cached() {
    if !common::asr_models_findable() {
        eprintln!("ASR models missing (run `pnpm fetch-asr-model`), skipping");
        return;
    }
    let t = TestEnv::with_recordings();
    let e = t.run(&["transcript", "--recording", CLIP_ID]).err(1);
    assert_eq!(e["kind"], "ffmpeg", "{e}");
    assert!(t.env.cache_root.join("transcript").read_dir().is_err(), "nothing cached after a failed run");
}

/// Every word of a transcript JSON as `(start, end, text)`, in order.
fn words(transcript: &serde_json::Value) -> Vec<(f64, f64, String)> {
    let segments = transcript["segments"].as_array().unwrap();
    segments
        .iter()
        .flat_map(|s| s["words"].as_array().unwrap())
        .map(|w| (w[0].as_f64().unwrap(), w[1].as_f64().unwrap(), w[2].as_str().unwrap().to_owned()))
        .collect()
}

/// Opt-in, needs the ASR and laughter models, ffmpeg and a real recording:
/// `STEAMREPLAY_SESSION_DIR=<…/gamerecordings/video/bg_…> cargo test --release -p steamreplay-cli --test transcript -- --ignored --nocapture`
#[test]
#[ignore]
fn a_real_recording_is_transcribed_cached_and_warmed_up() {
    let Some(dir) = common::real_recording() else { return };
    let t = TestEnv::with_recordings_root(dir.ancestors().nth(2).unwrap());
    let id = t.id_of(&dir);

    let started = std::time::Instant::now();
    let r = t.run(&["transcript", "--recording", &id]).ok();
    let seconds = started.elapsed().as_secs_f64();
    assert_eq!(r["cached"], false, "no cache yet");
    let duration = r["transcript"]["durationS"].as_f64().unwrap();
    let all = words(&r["transcript"]);
    eprintln!(
        "{} words in {duration:.0} s of audio, transcribed in {seconds:.1} s ({:.0} s per audio hour)",
        all.len(),
        seconds * 3600.0 / duration
    );
    assert!(!all.is_empty(), "{r}");
    for pair in all.windows(2) {
        assert!(pair[0].0 <= pair[1].0, "word starts go forward: {pair:?}");
    }
    for w in &all {
        assert!(0.0 <= w.0 && w.0 <= w.1 && w.1 <= duration, "inside the recording: {w:?}");
        assert!(!w.2.is_empty(), "{w:?}");
    }

    let again = t.run(&["transcript", "--recording", &id]).ok();
    assert_eq!(again["cached"], true);
    assert_eq!(again["transcript"], r["transcript"]);
    let cache = t.env.cache_root.join("transcript");
    assert_eq!(cache.read_dir().unwrap().count(), 1, "one cache file");

    let a = t.run(&["analyze", "--recording", &id]).ok();
    assert_eq!(a["steps"]["transcript"]["cached"], true, "{a}");
    assert_eq!(a["steps"]["transcript"]["words"], all.len(), "{a}");
    let a = t.run(&["analyze", "--recording", &id]).ok();
    for step in ["waveform", "sounds", "transcript"] {
        assert_eq!(a["steps"][step]["cached"], true, "{a}");
    }
}

/// Opt-in like the test above: five minutes of the real recording, as they grow by one and lose one. What
/// is kept are the words of the transcript before, and what is added are those of one made in one go.
#[test]
#[ignore]
fn a_recording_that_grows_and_is_trimmed_has_the_words_of_a_whole_transcript() {
    let Some(dir) = common::real_recording() else { return };
    let from = std::env::var("STEAMREPLAY_FIRST_CHUNK").map_or(400, |n| n.parse().unwrap());
    let transcript_of = |stages: &[(u32, u32)]| {
        let t = TestEnv::new();
        let root = t.scratch().join("gamerecordings");
        let copy = root.join("video").join(dir.file_name().unwrap());
        std::fs::create_dir_all(&copy).unwrap();
        t.set_setting("recordingsRootOverride", serde_json::Value::String(root.to_string_lossy().into_owned()));
        let mut last = None;
        for &(first, last_one) in stages {
            std::fs::remove_dir_all(&copy).unwrap();
            std::fs::create_dir_all(&copy).unwrap();
            for name in ["init-stream0.m4s".to_owned(), "init-stream1.m4s".to_owned()]
                .into_iter()
                .chain((first..=last_one).flat_map(|n| [0, 1].map(|s| format!("chunk-stream{s}-{:05}.m4s", from + n))))
            {
                std::fs::copy(dir.join(&name), copy.join(&name)).unwrap();
            }
            let started = std::time::Instant::now();
            let r = t.run(&["transcript", "--recording", &t.id_of(&copy)]).ok();
            assert_eq!(r["cached"], false);
            eprintln!("chunks {first}–{last_one}: {:.1} s", started.elapsed().as_secs_f64());
            last = Some(r["transcript"].clone());
        }
        last.unwrap()
    };
    // How many words `b` has at about the same time in `a`.
    let same = |a: &[(f64, f64, String)], b: &[(f64, f64, String)]| {
        b.iter().filter(|b| a.iter().any(|a| a.2 == b.2 && (a.0 - b.0).abs() < 0.3)).count()
    };
    let whole = words(&transcript_of(&[(0, 119)]));
    let grown = words(&transcript_of(&[(0, 99), (0, 109), (0, 119)]));
    eprintln!("grown: {} words, {} in one go, {} the same", grown.len(), whole.len(), same(&whole, &grown));
    assert!(!whole.is_empty());
    // Only what is around the seam is heard a second time, from a little elsewhere.
    assert!(same(&whole, &grown) as f64 >= 0.95 * whole.len().max(grown.len()) as f64);

    let cut = words(&transcript_of(&[(0, 119), (20, 119)]));
    let left: Vec<_> = whole.iter().filter(|w| w.0 >= 60.0).collect();
    assert_eq!(cut.len(), left.len());
    for (c, w) in cut.iter().zip(left) {
        assert!(c.2 == w.2 && (c.0 + 60.0 - w.0).abs() < 0.011, "{c:?} was {w:?}");
    }
    // Not asserted: made anew, the recognizer hears other pieces together and writes some words differently.
    let anew = words(&transcript_of(&[(20, 119)]));
    eprintln!("trimmed: {} words, {} made anew, {} the same", cut.len(), anew.len(), same(&anew, &cut));
}

/// Opt-in like the test above: ten minutes of the real recording copied into a temp tree, without
/// the minute in their middle (chunks 100–119 of the 200).
#[test]
#[ignore]
fn missing_chunks_get_no_words_and_no_segment_spans_them() {
    let Some(dir) = common::real_recording() else { return };
    let t = TestEnv::new();
    let root = t.scratch().join("gamerecordings");
    let copy = root.join("video").join(dir.file_name().unwrap());
    std::fs::create_dir_all(&copy).unwrap();
    let mut numbers: Vec<u32> = Vec::new();
    for entry in std::fs::read_dir(&dir).unwrap().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        match name.strip_prefix("chunk-stream0-").and_then(|n| n.strip_suffix(".m4s")) {
            Some(n) => numbers.push(n.parse().unwrap()),
            None if name.starts_with("chunk-") => {}
            None => _ = std::fs::copy(entry.path(), copy.join(&name)).unwrap(),
        }
    }
    numbers.sort_unstable();
    // From the 20th minute on, so the slice is inside the evening's talk.
    let first = numbers[0] + 400;
    assert!(numbers.contains(&(first + 199)), "the recording is shorter than 30 min");
    for n in (first..first + 200).filter(|n| !(first + 100..first + 120).contains(n)) {
        for stream in [0, 1] {
            let name = format!("chunk-stream{stream}-{n:05}.m4s");
            std::fs::copy(dir.join(&name), copy.join(&name)).unwrap();
        }
    }
    t.set_setting("recordingsRootOverride", serde_json::Value::String(root.to_string_lossy().into_owned()));

    let r = t.run(&["transcript", "--recording", &t.id_of(&copy)]).ok();
    let (gap_start, gap_end) = (300.0, 360.0);
    let segments = r["transcript"]["segments"].as_array().unwrap();
    assert!(!segments.is_empty(), "{r}");
    for s in segments {
        let (start, end) = (s["startS"].as_f64().unwrap(), s["endS"].as_f64().unwrap());
        assert!(end <= gap_start + 0.5 || start >= gap_end - 0.5, "segment {start}–{end} reaches into the gap");
    }
    for w in words(&r["transcript"]) {
        assert!(w.1 <= gap_start + 0.5 || w.0 >= gap_end - 0.5, "word in the gap: {w:?}");
    }
}
