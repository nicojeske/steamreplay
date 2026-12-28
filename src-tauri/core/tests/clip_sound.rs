//! A span of a Clip file's sound, sample by sample: it has to start exactly where it was asked to.

mod common;

use std::path::Path;

use steamreplay_core::media::audio::{EXCERPT_RATE, excerpt};
use steamreplay_core::media::ffmpeg;
use steamreplay_testkit::clip_file::{HZ, decoded_hz, five_streams, tone_hz};
use tokio_util::sync::CancellationToken;

use common::ffmpeg_or_skip;

/// A 6 s MP4 Clip that is silent but for a tone from 4.0 to 4.1 s; its sound track starts `late` seconds after the video.
fn make_clip(paths: &ffmpeg::FfmpegPaths, out: &Path, late: f64) {
    let tone = format!("aevalsrc=if(between(t+{late}\\,4\\,4.1)\\,0.5*sin(2*PI*1000*t)\\,0):s=48000:d={}", 6.0 - late);
    let status = std::process::Command::new(&paths.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error"])
        .args(["-f", "lavfi", "-i", "color=c=black:size=64x64:rate=10:duration=6"])
        .args(["-itsoffset", &late.to_string(), "-f", "lavfi", "-i", &tone])
        .args(["-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-c:a", "aac", "-y"])
        .arg(out)
        .status()
        .unwrap();
    assert!(status.success(), "ffmpeg could not make the test clip");
}

/// Where the tone starts and ends in the left channel of `pcm`, in seconds from its start.
fn tone(pcm: &[u8]) -> (f64, f64) {
    let left: Vec<i16> = pcm.as_chunks::<4>().0.iter().map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    let loud = |s: &i16| s.unsigned_abs() > 8000;
    let at = |i: usize| i as f64 / f64::from(EXCERPT_RATE);
    (at(left.iter().position(loud).expect("a tone")), at(left.iter().rposition(loud).unwrap()))
}

#[tokio::test]
async fn an_excerpt_starts_exactly_where_it_was_asked_to() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    for late in [0.0, 0.3] {
        let clip = tmp.path().join(format!("late {late}.mp4"));
        make_clip(&paths, &clip, late);
        for (from, to) in [(0.0, 6.0), (3.0, 5.0), (3.977, 4.5)] {
            let pcm = excerpt(&paths, &clip, from, to, &CancellationToken::new()).await.unwrap();
            let (start, end) = tone(&pcm);
            assert!(
                (from + start - 4.0).abs() < 0.002,
                "sound {late} s late, from {from}: the tone starts at {}",
                from + start
            );
            assert!(
                (from + end - 4.1).abs() < 0.002,
                "sound {late} s late, from {from}: the tone ends at {}",
                from + end
            );
            let length = pcm.len() as f64 / 4.0 / f64::from(EXCERPT_RATE);
            assert!(length <= to - from + 0.001, "{length} s for {from}..{to}");
        }
    }
}

#[tokio::test]
async fn a_file_without_sound_is_an_error() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let clip = tmp.path().join("silent.mp4");
    let status = std::process::Command::new(&paths.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error"])
        .args(["-f", "lavfi", "-i", "color=c=black:size=64x64:rate=10:duration=1", "-c:v", "libx264", "-y"])
        .arg(&clip)
        .status()
        .unwrap();
    assert!(status.success());
    assert!(excerpt(&paths, &clip, 0.0, 1.0, &CancellationToken::new()).await.is_err());
}

/// A Clip with Tracks has the Mix first and the Tracks behind it.
#[tokio::test]
async fn an_excerpt_is_of_the_first_audio_stream() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let clip = tmp.path().join("tracks.mp4");
    five_streams(&paths.ffmpeg, &clip, 2.0);
    assert!((decoded_hz(&paths.ffmpeg, &clip, &[]) - f64::from(HZ[0])).abs() > 100.0, "ffmpeg picks another one");

    let pcm = excerpt(&paths, &clip, 0.5, 1.5, &CancellationToken::new()).await.unwrap();
    let left: Vec<i16> = pcm.as_chunks::<4>().0.iter().map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    let hz = tone_hz(&left, EXCERPT_RATE);
    assert!((hz - f64::from(HZ[0])).abs() < 5.0, "{hz} Hz");
}
