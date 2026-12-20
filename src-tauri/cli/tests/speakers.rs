//! The `speakers` step of `analyze`: Speaker guesses from Fireshare, cached per recording.

mod common;

use common::fireshare::{FakeFireshare, Reply, TOKEN, refusing_url};
use common::{MAIN_ID, TestEnv};
use serde_json::{Value, json};

/// Waveform, sounds and transcript caches of `MAIN_ID`, so `analyze` only runs the `speakers` step.
fn warm_main(t: &TestEnv) {
    t.place_quiet(MAIN_ID);
    t.place_transcript(MAIN_ID);
}

#[test]
fn without_fireshare_settings_the_speakers_step_is_skipped_as_not_connected() {
    let t = TestEnv::with_recordings();
    warm_main(&t);
    let r = t.run(&["analyze", "--recording", MAIN_ID]).ok();
    assert_eq!(r["steps"]["speakers"]["skipped"], json!("notConnected"), "{r}");
    assert_eq!(speaker_files(&t), 0);
}

/// An env on [`common::speech_recording`] with its other caches warm and a transcript of `words`
/// (start times; each word 0.5 s), connected to Fireshare at `url`. `None` without ffmpeg.
fn speech_env(url: &str, words: &[f64]) -> Option<(TestEnv, String)> {
    let root = common::speech_recording()?;
    let t = TestEnv::with_recordings_root(root);
    let id = t.id_of(&root.join("video/bg_1445790_20261015_210120"));
    t.place_quiet(&id);
    place(&t, &id, words);
    t.set_setting("fireshareUrl", json!(url));
    t.set_setting("fireshareToken", json!(TOKEN));
    Some((t, id))
}

fn place(t: &TestEnv, id: &str, words: &[f64]) {
    let words: Vec<(f64, &str)> = words.iter().map(|&s| (s, "w")).collect();
    t.place_words(id, &words);
}

/// Word starts of lines that each span `len_s` (words a second apart, 0.5 s long), starting at
/// each of `starts`.
fn lines(starts: &[f64], len_s: f64) -> Vec<f64> {
    starts
        .iter()
        .flat_map(|&s| (0..).map(move |i| s + f64::from(i)).take_while(move |&w| w + 0.5 <= s + len_s))
        .collect()
}

fn analyze(t: &TestEnv, id: &str, extra: &[&str]) -> Value {
    let mut args = vec!["analyze", "--recording", id];
    args.extend(extra);
    t.run(&args).ok()["steps"]["speakers"].clone()
}

/// Files in the `speakers` cache folder.
fn speaker_files(t: &TestEnv) -> usize {
    std::fs::read_dir(t.env.cache_root.join("speakers")).map_or(0, |d| d.count())
}

#[test]
fn analyze_fetches_speaker_guesses_once_and_reports_them_cached_the_second_time() {
    let fake = FakeFireshare::start(vec![Reply::Answer]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&[10.0, 30.0, 50.0], 5.5)) else { return };
    let s = analyze(&t, &id, &[]);
    assert_eq!(
        (s["cached"].clone(), s["lines"].clone(), s["named"].clone()),
        (json!(false), json!(3), json!(3)),
        "{s}"
    );
    assert!(s["seconds"].is_number(), "{s}");
    let sent = fake.requests();
    assert_eq!(sent.len(), 1);
    let r = &sent[0];
    assert_eq!((r.method.as_str(), r.path.as_str()), ("POST", "/api/voices/identify"));
    assert_eq!(r.authorization.as_deref(), Some(format!("Bearer {TOKEN}").as_str()));
    assert_eq!((r.wav.rate, r.wav.channels, r.wav.bits), (16_000, 1, 16));
    assert!(r.wav.rms > 0.05, "the recording's tone, not silence: rms {}", r.wav.rms);
    assert_eq!(r.excerpts.len(), 3);
    for (_, start, end) in &r.excerpts {
        assert!((end - start - 5.5).abs() < 0.01, "a line from first word start to last word end: {start}–{end}");
        assert!(*start >= 0.0 && *end <= r.wav.seconds, "inside the WAV of {} s: {start}–{end}", r.wav.seconds);
    }
    let again = analyze(&t, &id, &[]);
    assert_eq!(
        (again["cached"].clone(), again["lines"].clone(), again["named"].clone()),
        (json!(true), json!(3), json!(3))
    );
    assert_eq!(fake.requests().len(), 1, "the second analyze sends nothing");
}

#[test]
fn cached_guesses_are_reported_cached_when_fireshare_is_no_longer_connected() {
    let fake = FakeFireshare::start(vec![Reply::Answer]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&[10.0], 3.5)) else { return };
    assert_eq!(analyze(&t, &id, &[])["cached"], json!(false));
    t.set_setting("fireshareUrl", json!(null));
    t.set_setting("fireshareToken", json!(null));
    let s = analyze(&t, &id, &[]);
    assert_eq!((s["cached"].clone(), s["lines"].clone()), (json!(true), json!(1)), "{s}");
    assert_eq!(fake.requests().len(), 1);
}

#[test]
fn the_refetch_flag_fetches_the_guesses_again() {
    let fake = FakeFireshare::start(vec![Reply::Answer, Reply::Nobody]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&[10.0, 30.0], 3.5)) else { return };
    analyze(&t, &id, &[]);
    let s = analyze(&t, &id, &["--refetch-speakers"]);
    assert_eq!(
        (s["cached"].clone(), s["lines"].clone(), s["named"].clone()),
        (json!(false), json!(2), json!(0)),
        "{s}"
    );
    assert_eq!(fake.requests().len(), 2);
    let cached = analyze(&t, &id, &[]);
    assert_eq!(
        (cached["cached"].clone(), cached["named"].clone()),
        (json!(true), json!(0)),
        "the new answer is cached"
    );
}

#[test]
fn batches_carry_at_most_three_minutes_of_speech_in_time_order() {
    // A 9.5-s line every 12 s over the whole recording: 35 lines, 332.5 s of speech.
    let starts: Vec<f64> = (0..35).map(|i| 2.0 + f64::from(i) * 12.0).collect();
    let fake = FakeFireshare::start(vec![Reply::Answer; 5]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&starts, 9.5)) else { return };
    let s = analyze(&t, &id, &[]);
    assert_eq!((s["lines"].clone(), s["named"].clone()), (json!(35), json!(35)), "{s}");
    let sent = fake.requests();
    assert!(sent.len() >= 2, "{} requests", sent.len());
    for r in &sent {
        assert!(r.speech_s() <= 180.0 + 1e-6, "{} s of speech in one request", r.speech_s());
        assert!(r.wav.seconds < 200.0, "a WAV of {} s", r.wav.seconds);
    }
    let ids: Vec<i64> = sent.iter().flat_map(|r| &r.excerpts).map(|(id, _, _)| id.parse().unwrap()).collect();
    let want: Vec<i64> = starts.iter().map(|s| (s * 1000.0) as i64).collect();
    assert_eq!(ids, want, "every line once, in time order, by its start in ms");
}

#[test]
fn lines_under_one_and_a_half_seconds_are_not_sent() {
    let fake = FakeFireshare::start(vec![Reply::Answer]);
    // Lines at 20 s (1.4 s long), 40 s (1.5 s) and 60 s (3 s).
    let words = [20.0, 20.9, 40.0, 41.0, 60.0, 61.0, 62.0, 62.5];
    let Some((t, id)) = speech_env(&fake.url, &words) else { return };
    let s = analyze(&t, &id, &[]);
    assert_eq!(s["lines"], json!(2), "{s}");
    let ids: Vec<String> = fake.requests()[0].excerpts.iter().map(|(id, _, _)| id.clone()).collect();
    assert_eq!(ids, ["40000", "60000"]);
}

#[test]
fn a_changed_transcript_makes_the_cached_guesses_invalid() {
    let fake = FakeFireshare::start(vec![Reply::Answer, Reply::Answer]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&[10.0], 3.5)) else { return };
    analyze(&t, &id, &[]);
    place(&t, &id, &lines(&[10.0, 30.0], 3.5));
    let s = analyze(&t, &id, &[]);
    assert_eq!((s["cached"].clone(), s["lines"].clone()), (json!(false), json!(2)), "{s}");
    assert_eq!(fake.requests().len(), 2);
}

/// Runs `analyze` and returns its `speakers` step, asserting that
/// the call succeeded and no guesses were cached.
fn skipped(t: &TestEnv, id: &str) -> Value {
    let s = analyze(t, id, &[]);
    assert_eq!(speaker_files(t), 0, "no cache after a skip: {s}");
    assert!(s["message"].is_string(), "{s}");
    s
}

#[test]
fn each_fireshare_failure_skips_the_step_with_its_own_reason_and_caches_nothing() {
    for (status, reason) in [
        (401, "rejected"),
        (403, "rejected"),
        (404, "noRoute"),
        (405, "noRoute"),
        (503, "unavailable"),
        (500, "serverError"),
    ] {
        let fake = FakeFireshare::start(vec![Reply::Status(status)]);
        let Some((t, id)) = speech_env(&fake.url, &lines(&[10.0], 3.5)) else { return };
        let s = skipped(&t, &id);
        assert_eq!(s["skipped"], json!(reason), "HTTP {status}: {s}");
        if reason == "rejected" {
            assert!(s["message"].as_str().unwrap().contains("API token"), "{s}");
        }
    }
}

#[test]
fn a_refused_connection_skips_the_step_as_unreachable() {
    let Some((t, id)) = speech_env(&refusing_url(), &lines(&[10.0], 3.5)) else { return };
    assert_eq!(skipped(&t, &id)["skipped"], json!("unreachable"));
}

#[test]
fn a_request_that_times_out_skips_the_step_as_unreachable() {
    let fake = FakeFireshare::start(vec![Reply::Hold]);
    let Some((mut t, id)) = speech_env(&fake.url, &lines(&[10.0], 3.5)) else { return };
    t.env.fireshare_timeout = std::time::Duration::from_millis(500);
    assert_eq!(skipped(&t, &id)["skipped"], json!("unreachable"));
}

#[test]
fn a_failing_second_batch_caches_nothing() {
    let starts: Vec<f64> = (0..35).map(|i| 2.0 + f64::from(i) * 12.0).collect();
    let fake = FakeFireshare::start(vec![Reply::Answer, Reply::Status(500)]);
    let Some((t, id)) = speech_env(&fake.url, &lines(&starts, 9.5)) else { return };
    assert_eq!(skipped(&t, &id)["skipped"], json!("serverError"));
    assert_eq!(fake.requests().len(), 2);
}

#[test]
fn without_a_url_or_a_token_the_step_is_skipped_as_not_connected() {
    let Some((t, id)) = speech_env("https://clips.example.com", &lines(&[10.0], 3.5)) else { return };
    t.set_setting("fireshareToken", json!(""));
    assert_eq!(skipped(&t, &id)["skipped"], json!("notConnected"));
}
