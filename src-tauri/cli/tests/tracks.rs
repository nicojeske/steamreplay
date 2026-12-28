//! A Nightcap Recording with separate Tracks: its Recording transcript has the lines of the Mic and of the
//! Voice Track, says who speaks, and only the Voice Track's lines go to Fireshare.

mod common;

use common::TestEnv;
use common::fireshare::{FakeFireshare, Reply, TOKEN};
use serde_json::{Value, json};
use steamreplay_core::app::{SOUNDS_CACHE_DIR, TRANSCRIPT_CACHE_DIR};
use steamreplay_core::media::ffmpeg;
use steamreplay_core::media::laughter::sounds;
use steamreplay_core::media::listen::Listen;
use steamreplay_core::transcript;
use steamreplay_testkit::nightcap::{self, Recording, SAMPLE_RATE, Sound, Sounds, Spec, Track, level_db};

/// The words of a line at `start_s`: one each second, half a second long.
fn line(start_s: f64, words: &[&'static str]) -> Vec<(f64, &'static str)> {
    words.iter().enumerate().map(|(i, &w)| (start_s + i as f64, w)).collect()
}

/// A Recording of 60 s with a tone on each Track and warm caches: the Mic says "wo bist du denn" at 10 s,
/// Voice "ich bin am Tor" at 12 s, while the Mic still speaks, and "komm mal her" at 30 s. `None` without ffmpeg.
fn recording() -> Option<(TestEnv, String, Recording)> {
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
    Some((t, id, r))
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
    let Some((t, id, _)) = recording() else { return };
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
    let Some((t, id, _)) = recording() else { return };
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
    let Some((t, id, _)) = recording() else { return };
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
    let Some((t, id, _)) = recording() else { return };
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
    let Some((t, id, _)) = recording() else { return };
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

/// Explosions are on Game, voices on Mic and Voice: each curve is looked for where its sound is.
#[test]
fn the_crash_curve_is_the_mixs_and_laughs_and_shouts_are_the_mics_and_voices() {
    let Some((t, id, _)) = recording() else { return };
    let mut people = t.quiet_curves(&id);
    (people.laugh[20], people.shout[20], people.crash[20]) = (0.5, 0.25, 0.75);
    t.place_curves(&id, &people);
    let mut mix = t.quiet_curves(&id);
    (mix.laugh[30], mix.shout[30], mix.crash[30]) = (0.5, 0.25, 0.125);
    t.place_mix_curves(&id, &mix);
    let r = t.run(&["scores", "--recording", &id, "--from", "15", "--to", "35"]).ok();
    let raw = |signal: &str| [r["signals"][signal]["raw"][5].as_f64(), r["signals"][signal]["raw"][15].as_f64()];
    assert_eq!(raw("laugh"), [Some(0.5), Some(0.0)]);
    assert_eq!(raw("shout"), [Some(0.25), Some(0.0)]);
    assert_eq!(raw("crash"), [Some(0.0), Some(0.125)]);
}

/// A warm-up of before the crash curve came from the Mix has only the caches of Mic and Voice: the Mix
/// is listened to then, and only then.
#[test]
fn analyze_listens_to_the_mix_for_crashes_when_that_cache_is_missing() {
    let Some((t, id, _)) = recording() else { return };
    if steamreplay_core::app::find_model(steamreplay_core::media::laughter::MODEL_FILE, None).is_err() {
        return eprintln!("the laughter model is missing (run `pnpm fetch-model`), skipping");
    }
    let cache = |dir: &str| t.env.cache_root.join(dir).read_dir().unwrap().count();
    assert_eq!(cache(SOUNDS_CACHE_DIR), 2);
    let detail = t.detail(&id);
    let mix =
        sounds::cache_path(&t.env.cache_root.join(SOUNDS_CACHE_DIR), &id, detail.chunks.first, detail.chunks.last);
    std::fs::remove_file(&mix).unwrap();
    let step = |t: &TestEnv| t.run(&["analyze", "--recording", &id]).ok()["steps"]["sounds"]["cached"].clone();
    assert_eq!(step(&t), json!(false));
    assert!(sounds::load(&mix).is_some());
    assert_eq!(step(&t), json!(true));
}

/// The Recording loses its oldest 9 s, so that all it says comes 9 s earlier.
#[test]
fn a_trimmed_recording_keeps_the_speaker_of_every_line_and_sends_only_voice() {
    let Some((t, id, r)) = recording() else { return };
    let fake = FakeFireshare::start(vec![Reply::Answer, Reply::Answer]);
    connect(&t, &fake);
    you_are(&t, 3, "Ana");
    t.run(&["analyze", "--recording", &id]).ok();
    t.hide_asr_models();
    r.trim(3);
    t.place_quiet(&id);
    let steps = t.run(&["analyze", "--recording", &id]).ok()["steps"].clone();
    assert_eq!((&steps["speakers"]["lines"], &steps["speakers"]["named"]), (&json!(2), &json!(2)), "{steps}");

    let sent = &fake.requests()[1];
    assert_eq!(sent.excerpts.len(), 2, "no line of the Mic");
    let level =
        |track: Track| level_db(&sent.wav.samples, track.tone_hz() * f64::from(SAMPLE_RATE) / f64::from(sent.wav.rate));
    assert!(level(Track::Voice) > -25.0 && level(Track::Mic) < -50.0, "{} {}", level(Track::Voice), level(Track::Mic));
    let (_, said) = page(&t, &id);
    assert_eq!(said, ["[0:01] Ana: wo bist du denn", "[0:03] Nico: ich bin am Tor", "[0:21] Nico: komm mal her"]);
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
    let r = nightcap::make(&ffmpeg, &root, Spec { chunks: 24, sounds, ..Default::default() });
    let pointer = t.scratch().join("pointer");
    std::fs::write(&pointer, root.to_str().unwrap()).unwrap();
    t.env.nightcap_pointer = Some(pointer);
    let id = format!("nightcap/bg/{}", r.folder);
    let said = segments(&t, &id);
    let check = |said: &[Value]| {
        said.iter().for_each(|s| eprintln!("{s}"));
        for track in ["mic", "voice"] {
            assert!(said.iter().any(|s| s[1] == track), "nothing on {track}");
        }
        assert!(said.windows(2).all(|w| w[0][0].as_f64() <= w[1][0].as_f64()), "in time order");
    };
    check(&said);
    let words = |lines: &[Value], track: &str, from_s: f64, to_s: f64| -> Vec<String> {
        let of_track = lines.iter().filter(|s| s[1] == track && (from_s..to_s).contains(&s[0].as_f64().unwrap()));
        of_track.flat_map(|s| s[3].as_str().unwrap().split(' ')).map(str::to_owned).collect()
    };

    // It grows from 72 s to 90 s. The last up to 30 s before that are heard again.
    r.append(6);
    eprintln!("-- grown");
    let grown = segments(&t, &id);
    check(&grown);
    for track in ["mic", "voice"] {
        assert_eq!(words(&said, track, 0.0, 35.0), words(&grown, track, 0.0, 35.0), "{track}");
    }
    let said = grown;

    // Its oldest 15 s go: what is left moves, each line on its Track.
    r.trim(5);
    eprintln!("-- trimmed");
    let trimmed = segments(&t, &id);
    check(&trimmed);
    for track in ["mic", "voice"] {
        let left = words(&trimmed, track, 0.0, 90.0);
        assert!(words(&said, track, 0.0, 90.0).ends_with(&left), "{track}");
    }
}
