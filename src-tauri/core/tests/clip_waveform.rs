//! The waveform of a single Clip file: decode into a pyramid, then load it from the cache.

use std::path::Path;
use std::sync::{Arc, Mutex};

use steamreplay_core::media::{self, ffmpeg};
use tokio_util::sync::CancellationToken;

const CLIP_S: f64 = 2.5;

fn ffmpeg_or_skip() -> Option<ffmpeg::FfmpegPaths> {
    match ffmpeg::locate(None) {
        Ok(paths) => Some(paths),
        Err(e) => {
            eprintln!("ffmpeg not found, skipping ({e})");
            None
        }
    }
}

/// A short MP4 Clip: a sine tone over black video.
fn make_clip(paths: &ffmpeg::FfmpegPaths, out: &Path) {
    let status = std::process::Command::new(&paths.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error"])
        .args(["-f", "lavfi", "-i", &format!("color=c=black:size=64x64:rate=10:duration={CLIP_S}")])
        .args(["-f", "lavfi", "-i", &format!("sine=frequency=440:sample_rate=48000:duration={CLIP_S}")])
        .args(["-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-c:a", "aac", "-shortest", "-y"])
        .arg(out)
        .status()
        .unwrap();
    assert!(status.success(), "ffmpeg could not make the test clip");
}

#[tokio::test]
async fn clip_decodes_into_a_pyramid_and_reloads_from_the_cache() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let clip = tmp.path().join("clip.mp4");
    make_clip(&paths, &clip);
    let cache = tmp.path().join("waveform");

    assert!(media::load_cached_clip(&cache, &clip).is_none(), "nothing cached before the first decode");

    let fractions = Arc::new(Mutex::new(Vec::new()));
    let seen = fractions.clone();
    let progress: ffmpeg::ProgressFn = Arc::new(move |f| seen.lock().unwrap().push(f));
    let a = media::analyze_clip(&paths, &cache, &clip, progress, &CancellationToken::new()).await.unwrap();

    // 10 ms bins: 2.5 s is about 250 bins (AAC padding may add a frame).
    let bins = a.pyramid.level0().len();
    assert!((245..=260).contains(&bins), "{bins} bins for a {CLIP_S} s clip");
    assert!(
        a.pyramid.level0().iter().filter(|b| b[2] > 0.05).count() > 200,
        "the tone is audible (ffmpeg sine: amplitude 1/8, RMS ≈ 0.088)"
    );
    assert!(a.gaps.is_empty());
    let meta = a.meta();
    assert!((meta.duration_s - CLIP_S).abs() < 0.1, "duration {}", meta.duration_s);
    assert_eq!(fractions.lock().unwrap().last().copied(), Some(1.0));

    let cached = media::load_cached_clip(&cache, &clip).expect("the second call loads the cache");
    assert_eq!(cached.pyramid, a.pyramid);
}

#[tokio::test]
async fn a_replaced_clip_file_is_not_served_from_the_old_cache() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let clip = tmp.path().join("clip.mp4");
    make_clip(&paths, &clip);
    let cache = tmp.path().join("waveform");
    media::analyze_clip(&paths, &cache, &clip, Arc::new(|_| {}), &CancellationToken::new()).await.unwrap();

    std::fs::write(&clip, b"not a video any more").unwrap();
    assert!(media::load_cached_clip(&cache, &clip).is_none());
    let err = media::analyze_clip(&paths, &cache, &clip, Arc::new(|_| {}), &CancellationToken::new()).await;
    assert!(err.is_err(), "undecodable audio is an error");
}
