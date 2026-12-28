//! A Nightcap Recording with separate Tracks: its Recording transcript has the lines of the Mic and of the
//! Voice Track, says who speaks, and only the Voice Track's lines go to Fireshare.

mod common;

use common::TestEnv;
use common::fireshare::{FakeFireshare, Reply, TOKEN};
use serde_json::{Value, json};
use steamreplay_core::app::TRANSCRIPT_CACHE_DIR;
use steamreplay_core::media::ffmpeg;
use steamreplay_core::media::listen::Listen;
use steamreplay_core::transcript;
use steamreplay_testkit::nightcap::{self, SAMPLE_RATE, Sound, Sounds, Spec, Track, level_db};

/// The words of a line at `start_s`: one each second, half a second long.
fn line(start_s: f64, words: &[&'static str]) -> Vec<(f64, &'static str)> {
    words.iter().enumerate().map(|(i, &w)| (start_s + i as f64, w)).collect()
}

/// A Recording of 60 s with a tone on each Track and warm caches: the Mic says "wo bist du denn" at 10 s,
/// Voice "ich bin am Tor" at 12 s, while the Mic still speaks, and "komm mal her" at 30 s. `None` without ffmpeg.
fn recording() -> Option<(TestEnv, String)> {
    let ffmpeg = match ffmpeg::locate(None) {
        Ok(paths) => paths.ffmpeg,
        Err(e) => {
            eprintln!("ffmpeg not found, skipping ({e})");
            return None;
        }
    };
    let mut t = TestEnv::new();
    let root = t.scratch().join("nightcap");
    let r = nightcap::make(&ffmpeg, &root, Spec { chunks: 20, ..Default::default() });
    let pointer = t.scratch().join("pointer");
    std::fs::write(&pointer, root.to_str().unwrap()).unwrap();
    t.env.nightcap_pointer = Some(pointer);
    let id = format!("nightcap/bg/{}", r.folder);
    t.place_quiet(&id);
    t.place_words_of(&id, Listen::Mic, &line(10.0, &["wo", "bist", "du", "denn"]));
    let voice = [line(12.0, &["ich", "bin", "am", "Tor"]), line(30.0, &["komm", "mal", "her"])].concat();
    t.place_words_of(&id, Listen::Voice, &voice);
    Some((t, id))
}

fn connect(t: &TestEnv, fake: &FakeFireshare) {
    t.set_setting("fireshareUrl", json!(fake.url));
    t.set_setting("fireshareToken", json!(TOKEN));
}

fn you_are(t: &TestEnv, id: u32, name: &str) {
    t.set_setting("youAre", json!({"personId": id, "name": name, "server": "https://clips.example.com"}));
}

/// `(startS, track, speaker, text)` of each segment `transcript` prints.
fn segments(t: &TestEnv, id: &str) -> Vec<Value> {
    let r = t.run(&["transcript", "--recording", id]).ok();
    let list = r["transcript"]["segments"].as_array().unwrap();
    list.iter().map(|s| json!([s["startS"], s["track"], s["speaker"], s["text"]])).collect()
}

/// The legend about the Mic, if there is one, and what is said on the only Context page.
fn page(t: &TestEnv, id: &str) -> (Option<String>, Vec<String>) {
    let r = t.run(&["context", "--recording", id]).ok();
    let text = std::fs::read_to_string(r["pages"][0]["path"].as_str().unwrap()).unwrap();
    let legend = text.lines().find(|l| l.contains("own microphone")).map(str::to_owned);
    (legend, text.lines().filter(|l| l.starts_with('[') && !l.contains("] ~")).map(str::to_owned).collect())
}

#[test]
fn the_lines_of_both_tracks_are_in_time_order_and_the_mics_are_the_recorders() {
    let Some((t, id)) = recording() else { return };
    assert_eq!(
        segments(&t, &id),
        [
            json!([10.0, "mic", "Recorder", "wo bist du denn"]),
            json!([12.0, "voice", null, "ich bin am Tor"]),
            json!([30.0, "voice", null, "komm mal her"]),
        ]
    );
    let (legend, said) = page(&t, &id);
    assert_eq!(said, ["[0:10] Recorder: wo bist du denn", "[0:12] ich bin am Tor", "[0:30] komm mal her"]);
    assert!(legend.unwrap().starts_with("- [time] Recorder: text:"));
}

#[test]
fn you_are_names_the_mic_lines_without_a_new_transcription() {
    let Some((t, id)) = recording() else { return };
    t.hide_asr_models(); // A transcription would fail.
    for name in ["Nico", "Nicolas"] {
        you_are(&t, 7, name);
        assert_eq!(segments(&t, &id)[0], json!([10.0, "mic", name, "wo bist du denn"]));
        let (legend, said) = page(&t, &id);
        assert_eq!(said[0], format!("[0:10] {name}: wo bist du denn"));
        assert!(legend.unwrap().contains(&format!("{name} is who recorded this")));
    }
}

#[test]
fn only_the_voice_tracks_lines_and_sound_go_to_fireshare() {
    let Some((t, id)) = recording() else { return };
    let fake = FakeFireshare::start(vec![Reply::Answer]);
    connect(&t, &fake);
    you_are(&t, 3, "Ana");
    let step = t.run(&["analyze", "--recording", &id]).ok()["steps"]["speakers"].clone();
    assert_eq!((&step["lines"], &step["named"]), (&json!(2), &json!(2)), "{step}");

    let sent = fake.requests();
    assert_eq!(sent.len(), 1);
    let lengths: Vec<f64> = sent[0].excerpts.iter().map(|(_, from, to)| to - from).collect();
    assert_eq!(lengths, [3.5, 2.5], "the two lines on Voice");
    let wav = &sent[0].wav;
    let level = |track: Track| level_db(&wav.samples, track.tone_hz() * f64::from(SAMPLE_RATE) / f64::from(wav.rate));
    assert!(level(Track::Voice) > -25.0, "{}", level(Track::Voice));
    for other in [Track::Mic, Track::Game, Track::Other] {
        assert!(level(other) < -50.0, "{other:?} was sent: {}", level(other));
    }

    let (_, said) = page(&t, &id);
    assert_eq!(said, ["[0:10] Ana: wo bist du denn", "[0:12] Nico: ich bin am Tor", "[0:30] Nico: komm mal her"]);
    let speakers: Vec<Value> = segments(&t, &id).iter().map(|s| s[2].clone()).collect();
    assert_eq!(speakers, ["Ana", "Nico", "Nico"]);
}

#[test]
fn another_you_are_keeps_the_guesses_and_drops_those_of_oneself_on_voice() {
    let Some((t, id)) = recording() else { return };
    let fake = FakeFireshare::start(vec![Reply::Answer]);
    connect(&t, &fake);
    t.run(&["analyze", "--recording", &id]).ok();
    // The fake finds Nico (7) in every line.
    you_are(&t, 7, "Nico");
    let step = t.run(&["analyze", "--recording", &id]).ok()["steps"]["speakers"].clone();
    assert_eq!((&step["cached"], fake.requests().len()), (&json!(true), 1), "{step}");
    let (_, said) = page(&t, &id);
    assert_eq!(said, ["[0:10] Nico: wo bist du denn", "[0:12] ich bin am Tor", "[0:30] komm mal her"]);
}

#[test]
fn a_transcript_of_the_mix_or_of_one_track_is_not_taken_for_the_whole() {
    let Some((t, id)) = recording() else { return };
    std::fs::remove_dir_all(t.env.cache_root.join(TRANSCRIPT_CACHE_DIR)).unwrap();
    let cached = || transcript::load_cached(&t.env.cache_root, &t.detail(&id)).map(|found| found.segments.len());
    t.place_words(&id, &line(10.0, &["von", "der", "Mischung"]));
    assert_eq!(cached(), None);
    t.place_words_of(&id, Listen::Mic, &line(10.0, &["wo"]));
    assert_eq!(cached(), None);
    t.place_words_of(&id, Listen::Voice, &[]);
    assert_eq!(cached(), Some(1));
    assert_eq!(segments(&t, &id), [json!([10.0, "mic", "Recorder", "wo"])]);
}

#[test]
#[ignore = "needs the speech models and SPEECH_MIC and SPEECH_VOICE: two sound files with speech"]
fn real_speech_on_two_tracks_gives_lines_from_both() {
    let file = |name: &str| std::path::PathBuf::from(std::env::var(name).unwrap());
    let ffmpeg = ffmpeg::locate(None).unwrap().ffmpeg;
    let mut t = TestEnv::new();
    let root = t.scratch().join("nightcap");
    let sounds = Sounds {
        mic: Sound::File(file("SPEECH_MIC")),
        voice: Sound::File(file("SPEECH_VOICE")),
        game: Sound::Silence,
        other: Sound::Silence,
    };
    let r = nightcap::make(&ffmpeg, &root, Spec { chunks: 30, sounds, ..Default::default() });
    let pointer = t.scratch().join("pointer");
    std::fs::write(&pointer, root.to_str().unwrap()).unwrap();
    t.env.nightcap_pointer = Some(pointer);
    let id = format!("nightcap/bg/{}", r.folder);
    let said = segments(&t, &id);
    for s in &said {
        eprintln!("{s}");
    }
    for track in ["mic", "voice"] {
        assert!(said.iter().any(|s| s[1] == track), "nothing on {track}");
    }
    assert!(said.windows(2).all(|w| w[0][0].as_f64() <= w[1][0].as_f64()), "in time order");
}
