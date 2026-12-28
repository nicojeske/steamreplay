//! A Nightcap Recording that is trimmed: its highlights and suggestions stay on the same footage in
//! what the CLI says, and times read before the trim still mean what they did.

mod common;

use common::TestEnv;
use serde_json::{Value, json};
use steamreplay_core::media::ffmpeg;
use steamreplay_testkit::nightcap::{self, Recording, SAMPLE_RATE, Sound, Sounds, Spec, Track, level_db};

/// The tone the Mic has `t` seconds after the footage's first moment: another one in every chunk.
fn tone_hz(t: f64) -> f64 {
    400.0 + 200.0 * (t / 3.0).floor()
}

/// Eight chunks of a Recording that was trimmed before, so its offset is not 0; its id in the CLI.
fn recording() -> Option<(TestEnv, Recording, String)> {
    let ff = match ffmpeg::locate(None) {
        Ok(ff) => ff,
        Err(e) => {
            eprintln!("ffmpeg not found, skipping ({e})");
            return None;
        }
    };
    let mut t = TestEnv::new();
    let root = t.scratch().join("nightcap");
    let mic = Sound::Lavfi("aevalsrc=exprs='0.125*sin(2*PI*(400+200*floor(t/3))*t)':s=48000".into());
    let sounds = Sounds { mic, ..Default::default() };
    let r = nightcap::make(&ff.ffmpeg, &root, Spec { first_chunk: 101, chunks: 8, sounds, ..Default::default() });
    let pointer = t.scratch().join("pointer");
    std::fs::write(&pointer, format!("{}\n", root.display())).unwrap();
    t.env.nightcap_pointer = Some(pointer);
    let id = format!("nightcap/bg/{}", r.folder);
    Some((t, r, id))
}

/// `(startS, endS)` of the first segment of each record in the CLI's listing.
fn listed(t: &TestEnv, id: &str) -> Vec<(f64, f64)> {
    let out = t.run(&["highlights", "list", "--recording", id]).ok();
    let range = |r: &Value| (r["segments"][0]["startS"].as_f64().unwrap(), r["segments"][0]["endS"].as_f64().unwrap());
    out["records"].as_array().unwrap().iter().map(range).collect()
}

/// The level of `hz` in what the Mic says from `start_s` to `end_s` of the footage there is now.
fn mic_level(r: &Recording, (start_s, end_s): (f64, f64), hz: f64) -> f64 {
    let at = |s: f64| (s * f64::from(SAMPLE_RATE)) as usize;
    level_db(&r.samples(Track::Mic.stream())[at(start_s)..at(end_s)], hz)
}

fn suggest(t: &TestEnv, id: &str, more: &[&str], (start_s, end_s): (f64, f64)) -> common::Ran {
    let batch = json!([{"startS": start_s, "endS": end_s, "kind": "funny", "title": "T", "reason": "R", "rank": 3}]);
    let args = ["highlights", "suggest", "--recording", id, "--model", "opus"];
    t.run_with_stdin(&[&args, more].concat(), &batch.to_string())
}

#[test]
fn a_suggestion_keeps_its_tone_when_the_oldest_chunks_go() {
    let Some((t, r, id)) = recording() else { return };
    let range = (12.5, 14.5);
    let hz = tone_hz(range.0);
    suggest(&t, &id, &[], range).ok();
    assert_eq!(listed(&t, &id), [range]);
    assert!(mic_level(&r, range, hz) > -25.0);

    r.trim(3);

    assert_eq!(listed(&t, &id), [(3.5, 5.5)]);
    assert!(mic_level(&r, (3.5, 5.5), hz) > -25.0, "the same tone");
    assert!(mic_level(&r, (3.5, 5.5), tone_hz(3.5)) < -60.0, "not the one that was there before");
}

#[test]
fn times_read_before_a_trim_go_back_with_the_offset_they_had() {
    let Some((t, r, id)) = recording() else { return };
    t.place_transcript(&id);
    t.place_quiet(&id);
    let read = t.run(&["context", "--recording", &id]).ok();
    assert_eq!(read["offsetS"], 300.0);
    let offset = read["offsetS"].to_string();
    let sheet = |more: &[&str]| t.run(&[&["frames", "--recording", &id, "--span", "2", "--tiles", "3"], more].concat());
    let before = sheet(&["--at", "15.5"]).ok();

    r.trim(3);

    let out = suggest(&t, &id, &["--offset", &offset], (12.5, 14.5)).ok();
    assert_eq!(out["added"][0]["segments"], json!([{"startS": 12.5, "endS": 14.5}]), "answered in the reader's times");
    assert_eq!(listed(&t, &id), [(3.5, 5.5)]);
    // The end of the footage is still 24 s in the reader's times.
    assert_eq!(suggest(&t, &id, &["--offset", &offset], (23.0, 24.5)).err(1)["kind"], "invalid");
    suggest(&t, &id, &["--offset", &offset], (22.0, 24.0)).ok();

    let after = sheet(&["--at", "15.5", "--offset", &offset]).ok();
    assert_eq!(after["tiles"], before["tiles"]);
    assert_eq!(after["path"], sheet(&["--at", "6.5"]).ok()["path"], "the frames of 9 s less now");
    let gone = sheet(&["--at", "5", "--offset", &offset]).err(2);
    assert!(gone["message"].as_str().unwrap().contains("trimmed"), "{gone}");
}

#[test]
fn a_suggestion_wholly_in_trimmed_footage_reads_trimmed_and_is_on_no_page() {
    let Some((t, r, id)) = recording() else { return };
    suggest(&t, &id, &[], (0.5, 2.5)).ok();
    r.trim(3);
    t.place_transcript(&id);
    t.place_quiet(&id);

    assert_eq!(listed(&t, &id), [(-8.5, -6.5)]);
    let text = t.run(&["highlights", "list", "--recording", &id, "--lines"]);
    assert!(text.stdout.contains("trimmed"), "{}", text.stdout);
    let read = t.run(&["context", "--recording", &id]).ok();
    let content = |v: &Value| std::fs::read_to_string(v.as_str().unwrap()).unwrap();
    assert!(content(&read["overview"]).lines().any(|l| l.starts_with("[trimmed]")));
    assert!(!content(&read["pages"][0]["path"]).lines().any(|l| l.starts_with("[trimmed]")));
}
