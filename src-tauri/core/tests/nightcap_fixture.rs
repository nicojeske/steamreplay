//! The shared six-stream Nightcap Recording (`steamreplay_testkit::nightcap`): what the other tests build on.

mod common;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;
use steamreplay_core::steam::locate::SteamAccount;
use steamreplay_core::steam::recordings::{SessionDetail, get_session};
use steamreplay_testkit::nightcap::{
    self, MarkerSpec, Recording, SAMPLE_RATE, Sound, Sounds, Spec, Track, VideoCodec, level_db,
};

fn detail(root: &Path, r: &Recording) -> SessionDetail {
    let account = SteamAccount { account_id: "x".into(), recordings_root: root.to_owned(), export_dir: None };
    get_session(&[account], &HashMap::new(), &format!("x/bg/{}", r.folder), |utc| utc).unwrap()
}

/// Seconds of `samples` that are not silent.
fn sounding_s(samples: &[f32]) -> f64 {
    samples.iter().filter(|s| s.abs() > 1e-3).count() as f64 / f64::from(SAMPLE_RATE)
}

#[test]
fn six_streams_with_a_tone_per_track() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 2, ..Default::default() });

    assert_eq!(r.folder, "bg_4000001_20261227_193005");
    for stream in 0..6 {
        assert!(r.chunk(stream, 1).is_file() && r.chunk(stream, 2).is_file(), "stream {stream}");
        assert!(!r.chunk(stream, 3).exists(), "stream {stream} has as many chunks as the others");
    }
    let mix = r.samples(1);
    for track in Track::ALL {
        let own = r.samples(track.stream());
        for tone in Track::ALL {
            let level = level_db(&own, tone.tone_hz());
            assert_eq!(level > -25.0, tone == track, "{tone:?} on {track:?}: {level} dB");
            assert!(level > -25.0 || level < -60.0, "{tone:?} on {track:?}: {level} dB");
        }
        let level = level_db(&mix, track.tone_hz());
        assert!(level > -25.0, "{track:?} in the Mix: {level} dB");
    }

    let info: Value = serde_json::from_str(&fs::read_to_string(r.dir.join("nightcap.json")).unwrap()).unwrap();
    assert_eq!(info["format"], 1);
    assert_eq!(info["game"], "Nightcap Fake Game");
    assert_eq!(info["start"], "2026-12-27T19:30:05.120Z");
    let mpd = detail(dir.path(), &r).mpd.unwrap();
    assert_eq!((mpd.start_number, mpd.period_start_s), (1, 0.0));
    assert_eq!(mpd.audio.rep_id, "1", "the Mix is the first audio stream");
    assert!(mpd.video.codecs.starts_with("avc1."), "{}", mpd.video.codecs);
}

/// As a released Nightcap writes them. The sample entry and the codecs string say how to decode the video.
#[test]
fn hevc_and_av1() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let encoders = std::process::Command::new(&ff.ffmpeg).args(["-v", "error", "-encoders"]).output().unwrap().stdout;
    let encoders = String::from_utf8_lossy(&encoders).into_owned();
    let dir = tempfile::tempdir().unwrap();
    for (codec, encoder, entry, codecs) in
        [(VideoCodec::Hevc, "libx265", "hev1", "hev1.1.6.L"), (VideoCodec::Av1, "libsvtav1", "av01", "av01.0.")]
    {
        if !encoders.contains(encoder) {
            eprintln!("this ffmpeg has no {encoder}, skipping");
            continue;
        }
        let spec = Spec { appid: codec as u32 + 1, chunks: 1, codec, ..Default::default() };
        let r = nightcap::make(&ff.ffmpeg, dir.path(), spec);
        let init = fs::read(r.dir.join("init-stream0.m4s")).unwrap();
        assert!(init.windows(4).any(|w| w == entry.as_bytes()), "{codec:?} as {entry}");
        let mpd = detail(dir.path(), &r).mpd.unwrap();
        assert!(mpd.video.codecs.starts_with(codecs), "{codec:?}: {}", mpd.video.codecs);
    }
}

#[test]
fn own_sound_per_track() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let one_second = "sine=frequency=440:sample_rate=16000:duration=1";
    let wav = dir.path().join("one second's.wav");
    let made = std::process::Command::new(&ff.ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", one_second])
        .arg(&wav)
        .status()
        .unwrap();
    assert!(made.success());
    let sounds = Sounds {
        game: Sound::Silence,
        mic: Sound::File(wav),
        voice: Sound::Lavfi(one_second.into()),
        ..Default::default()
    };
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 1, sounds, ..Default::default() });

    assert_eq!(sounding_s(&r.samples(Track::Game.stream())), 0.0);
    for track in [Track::Mic, Track::Voice] {
        let samples = r.samples(track.stream());
        let s = sounding_s(&samples);
        assert!((0.95..1.1).contains(&s), "{track:?} sounds for {s} s");
        assert!(samples.len() as f64 / f64::from(SAMPLE_RATE) > 2.9, "silence up to the end of the chunk");
    }
}

#[test]
fn grows_and_is_trimmed() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let marker = |time_ms, achievement: Option<&str>| MarkerSpec { time_ms, achievement: achievement.map(Into::into) };
    let spec = Spec {
        first_chunk: 101,
        chunks: 2,
        markers: vec![marker(301_000, None), marker(304_500, Some("First Win"))],
        ..Default::default()
    };
    let r = nightcap::make(&ff.ffmpeg, dir.path(), spec);
    let d = detail(dir.path(), &r);
    assert_eq!((d.chunks.first, d.chunks.last, d.offset_s), (101, 102, 300.0));
    assert_eq!(d.summary.app_id, "4000001");
    let times: Vec<_> = d.markers.iter().map(|m| (m.video_time_s, m.title.as_str())).collect();
    assert_eq!(times, [(1.0, ""), (4.5, "First Win")]);
    let before = fs::read(r.chunk(3, 102)).unwrap();

    r.append(2);
    assert_eq!(r.chunks(), [101, 102, 103, 104]);
    assert_eq!(fs::read(r.chunk(3, 102)).unwrap(), before, "chunks on disk stay as they are");
    // A sine that goes on where it was: no step at the seam is larger than within the tone.
    let mic = r.samples(Track::Mic.stream());
    assert!(mic.len() as f64 / f64::from(SAMPLE_RATE) > 11.9);
    let step = |w: &[f32]| (w[1] - w[0]).abs();
    let largest = |s: &[f32]| s.windows(2).map(step).fold(0.0, f32::max);
    let (inside, seam) = (&mic[48_000..96_000], &mic[270_000..310_000]);
    assert!(largest(seam) < 1.1 * largest(inside), "{} at the seam, {} before", largest(seam), largest(inside));

    // As another process does it.
    let r = Recording::open(&ff.ffmpeg, &r.dir);
    r.trim(1);
    let d = detail(dir.path(), &r);
    assert_eq!((d.chunks.first, d.chunks.last, d.offset_s), (102, 104, 303.0));
    assert_eq!(d.mpd.as_ref().map(|m| (m.start_number, m.period_start_s)), Some((102, 303.0)));
    let times: Vec<_> = d.markers.iter().map(|m| (m.video_time_s, m.title.as_str())).collect();
    assert_eq!((times, d.markers_outside), (vec![(1.5, "First Win")], 0));

    r.trim(3);
    assert!(!r.dir.exists() && !r.timeline().exists());
}

#[test]
fn age_of_the_manifest() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 1, format: None, ..Default::default() });
    assert!(!r.dir.join("nightcap.json").exists());
    let age = || fs::metadata(r.dir.join("session.mpd")).unwrap().modified().unwrap().elapsed();
    assert!(age().unwrap() > Duration::from_secs(3000), "finished");
    r.set_age(Duration::from_secs(2));
    assert!((2.0..60.0).contains(&age().unwrap().as_secs_f64()));
    r.set_recording();
    assert!(age().is_err(), "written in the future, so new for as long as a test runs");
    r.append(1);
    assert!(age().unwrap() > Duration::from_secs(3000), "every change leaves it finished");
}
