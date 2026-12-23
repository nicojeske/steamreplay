mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use common::{EMPTY_ID, MAIN_ID, TestEnv};
use serde_json::Value;
use steamreplay_core::media::ffmpeg;

// The synthetic recording: 5 chunks of 3 s (no MPD, so the default segment length), chunk 3 deleted.
const SEGMENT_S: f64 = 3.0;
const CHUNKS: std::ops::RangeInclusive<u32> = 1..=5;
const MISSING_CHUNK: u32 = 3;
const DURATION_S: f64 = 15.0;

/// Source size of the synthetic footage. Sheets scale it to 480 px wide: 480x270.
const SOURCE: (u32, u32) = (320, 180);

fn ffmpeg_or_skip() -> Option<ffmpeg::FfmpegPaths> {
    match ffmpeg::locate(None) {
        Ok(paths) => Some(paths),
        Err(e) => {
            eprintln!("ffmpeg not found, skipping ({e})");
            None
        }
    }
}

/// A recording in Steam's layout made with ffmpeg's test source: `init-stream0.m4s` and numbered
/// chunks of 3 s each, the chunk [`MISSING_CHUNK`] removed. Returns the env and the recording's id.
fn synthetic_recording(paths: &ffmpeg::FfmpegPaths) -> (TestEnv, String) {
    let t = TestEnv::new();
    let root = t.scratch().join("gamerecordings");
    let dir = root.join("video/bg_1445790_20261015_210120");
    std::fs::create_dir_all(&dir).unwrap();
    let status = Command::new(&paths.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i"])
        .arg(format!("testsrc2=size={}x{}:rate=10:duration={DURATION_S}", SOURCE.0, SOURCE.1))
        .args(["-c:v", "libx264", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p"])
        .args(["-f", "dash", "-seg_duration", &SEGMENT_S.to_string(), "-use_template", "1", "-use_timeline", "0"])
        .args(["-init_seg_name", "init-stream$RepresentationID$.m4s"])
        .args(["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s"])
        // `/` only: with `\` ffmpeg's dash muxer does not find the folder and writes the chunks to the current one.
        .arg(dir.join("out.mpd").to_str().unwrap().replace('\\', "/"))
        .status()
        .unwrap();
    assert!(status.success(), "ffmpeg could not make the test footage");
    std::fs::remove_file(dir.join("out.mpd")).unwrap();
    for n in CHUNKS {
        assert!(dir.join(format!("chunk-stream0-{n:05}.m4s")).is_file(), "chunk {n}");
    }
    std::fs::remove_file(dir.join(format!("chunk-stream0-{MISSING_CHUNK:05}.m4s"))).unwrap();
    t.set_setting("recordingsRootOverride", Value::String(root.to_string_lossy().into_owned()));
    let id = t.id_of(&dir);
    (t, id)
}

/// Width and height of an image file, read by ffprobe.
fn size_of(paths: &ffmpeg::FfmpegPaths, image: &Path) -> (u64, u64) {
    let out = Command::new(&paths.ffprobe)
        .args(["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0"])
        .arg(image)
        .output()
        .unwrap();
    let text = String::from_utf8(out.stdout).unwrap();
    let (w, h) = text.trim().split_once(',').unwrap_or_else(|| panic!("ffprobe said {text:?}"));
    (w.parse().unwrap(), h.parse().unwrap())
}

fn tiles(reply: &Value) -> Vec<(f64, bool)> {
    reply["tiles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| (t["atS"].as_f64().unwrap(), t["missing"].as_bool().unwrap()))
        .collect()
}

fn path_of(reply: &Value) -> PathBuf {
    PathBuf::from(reply["path"].as_str().unwrap())
}

fn assert_times(got: &[(f64, bool)], want: &[f64]) {
    let got: Vec<f64> = got.iter().map(|t| t.0).collect();
    assert_eq!(got.len(), want.len(), "{got:?}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() < 0.006, "tile times {got:?}, wanted {want:?}");
    }
}

#[test]
fn argument_mistakes_are_usage_errors_without_ffmpeg() {
    let t = TestEnv::with_recordings();
    // No ffmpeg anywhere: a usage error must come before the lookup.
    t.set_setting("ffmpegDir", Value::String(t.scratch().join("no-ffmpeg").to_string_lossy().into_owned()));
    for extra in [&["--tiles", "0"][..], &["--tiles", "13"], &["--span", "0"], &["--span", "0.5"], &["--span", "601"]] {
        let mut args = vec!["frames", "--recording", MAIN_ID, "--at", "100"];
        args.extend_from_slice(extra);
        let e = t.run(&args).err(2);
        assert_eq!(e["kind"], "usage", "{extra:?}: {e}");
    }
    for at in ["-1", "99999", "nan"] {
        let e = t.run(&["frames", "--recording", MAIN_ID, "--at", at]).err(2);
        assert_eq!(e["kind"], "usage", "--at {at}: {e}");
    }
}

#[test]
fn unknown_recordings_are_not_found_and_empty_ones_invalid() {
    let t = TestEnv::with_recordings();
    let e = t.run(&["frames", "--recording", "custom/bg/nope", "--at", "1"]).err(1);
    assert_eq!(e["kind"], "notFound", "{e}");
    let e = t.run(&["frames", "--recording", EMPTY_ID, "--at", "1"]).err(1);
    assert_eq!(e["kind"], "invalid", "{e}");
}

#[test]
fn without_ffmpeg_a_valid_call_fails_as_ffmpeg() {
    let t = TestEnv::with_recordings();
    t.set_setting("ffmpegDir", Value::String(t.scratch().join("no-ffmpeg").to_string_lossy().into_owned()));
    // The settings folder is only the first place looked in; skip where ffmpeg is on the PATH.
    if ffmpeg::locate(None).is_ok() {
        eprintln!("ffmpeg is installed here and found past the settings folder, skipping");
        return;
    }
    let e = t.run(&["frames", "--recording", MAIN_ID, "--at", "100"]).err(1);
    assert_eq!(e["kind"], "ffmpeg", "{e}");
}

#[test]
fn a_sheet_has_three_tiles_per_row_at_480_px_each_and_even_tile_times() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    let r = t.run(&["frames", "--recording", &id, "--at", "7.5", "--span", "12", "--tiles", "6"]).ok();
    assert_eq!(r["recording"], id.as_str());
    assert_eq!(r["cached"], false);
    assert_times(&tiles(&r), &[2.5, 4.5, 6.5, 8.5, 10.5, 12.5]);
    // 6 tiles: 3 per row, 2 rows. 320x180 footage scales to 480x270.
    assert_eq!((r["width"].as_u64(), r["height"].as_u64()), (Some(1440), Some(540)), "{r}");
    let path = path_of(&r);
    assert!(path.is_file(), "{r}");
    assert!(path.starts_with(t.env.cache_root.join("frames")), "{r}");
    assert_eq!(size_of(&paths, &path), (1440, 540));
}

#[test]
fn tiles_in_the_missing_chunk_are_flagged_and_the_others_are_not() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    let r = t.run(&["frames", "--recording", &id, "--at", "7.5", "--span", "12", "--tiles", "6"]).ok();
    // Chunk 3 holds 6 s to 9 s: the tiles at 6.5 s and 8.5 s.
    let missing: Vec<bool> = tiles(&r).iter().map(|t| t.1).collect();
    assert_eq!(missing, [false, false, true, true, false, false], "{r}");
    assert!(path_of(&r).is_file());
}

#[test]
fn a_window_near_the_start_or_end_is_clamped_to_the_recording() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    // Window [-5, 7] becomes [0, 7].
    let start = t.run(&["frames", "--recording", &id, "--at", "1", "--span", "12", "--tiles", "7"]).ok();
    assert_times(&tiles(&start), &[0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5]);
    // Window [8, 20] becomes [8, 15].
    let end = t.run(&["frames", "--recording", &id, "--at", "14", "--span", "12", "--tiles", "7"]).ok();
    assert_times(&tiles(&end), &[8.5, 9.5, 10.5, 11.5, 12.5, 13.5, 14.5]);
    // 7 tiles: three rows, the last one with a single tile.
    assert_eq!((start["width"].as_u64(), start["height"].as_u64()), (Some(1440), Some(810)), "{start}");
}

#[test]
fn a_tile_at_the_very_end_of_a_chunk_still_gets_a_frame() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    // One tile at 2.99 s: past the last frame of chunk 1 (at 2.9 s), which is then held.
    let r = t.run(&["frames", "--recording", &id, "--at", "2.99", "--span", "1", "--tiles", "1"]).ok();
    assert_eq!(tiles(&r).len(), 1);
    assert!(!tiles(&r)[0].1, "{r}");
    assert_eq!(size_of(&paths, &path_of(&r)).0, 1440);
}

#[test]
fn a_second_identical_call_is_answered_from_the_cache() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    let args = ["frames", "--recording", &id, "--at", "7.5", "--span", "12", "--tiles", "6"];
    let first = t.run(&args).ok();
    assert_eq!(first["cached"], false);
    let sheet = path_of(&first);
    let modified = std::fs::metadata(&sheet).unwrap().modified().unwrap();
    let second = t.run(&args).ok();
    assert_eq!(second["cached"], true, "{second}");
    for key in ["path", "width", "height", "tiles"] {
        assert_eq!(second[key], first[key], "{key}");
    }
    assert_eq!(std::fs::metadata(&sheet).unwrap().modified().unwrap(), modified, "not written again");
    // Another window is another sheet.
    let other = t.run(&["frames", "--recording", &id, "--at", "7.5", "--span", "12", "--tiles", "3"]).ok();
    assert_eq!(other["cached"], false);
    assert_ne!(other["path"], first["path"]);
    // No temp files are left behind.
    let left: Vec<_> = std::fs::read_dir(sheet.parent().unwrap()).unwrap().flatten().map(|e| e.file_name()).collect();
    assert!(left.iter().all(|n| n.to_string_lossy().ends_with(".jpg")), "{left:?}");
}

#[test]
fn a_sheet_where_every_tile_is_missing_is_black_but_still_made() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    let r = t.run(&["frames", "--recording", &id, "--at", "7.5", "--span", "1", "--tiles", "2"]).ok();
    assert!(tiles(&r).iter().all(|t| t.1), "{r}");
    assert!(path_of(&r).is_file());
    assert_eq!((r["width"].as_u64().unwrap(), r["height"].as_u64().unwrap()), (1440, 270), "{r}");
}

/// Opt-in: `STEAMREPLAY_SESSION_DIR=<…/gamerecordings/video/bg_…>`, a real recording with footage.
#[test]
#[ignore]
fn a_real_recording_gets_a_sheet_at_a_mid_chunk_time() {
    let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
        eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
        return;
    };
    let Some(paths) = ffmpeg_or_skip() else { return };
    let dir = PathBuf::from(dir);
    let t = TestEnv::with_recordings_root(dir.parent().unwrap().parent().unwrap());
    let id = t.id_of(&dir);
    // 10 min and 1.7 s in: not the first keyframe of a chunk.
    let r = t.run(&["frames", "--recording", &id, "--at", "601.7"]).ok();
    let sheet = path_of(&r);
    assert!(sheet.is_file(), "{r}");
    let (w, h) = size_of(&paths, &sheet);
    assert_eq!((r["width"].as_u64(), r["height"].as_u64()), (Some(w), Some(h)), "{r}");
    assert_eq!(w, 1440, "three tiles of 480 px");
    assert_eq!(tiles(&r).len(), 6);
    eprintln!("{}x{} sheet at {}", w, h, sheet.display());
}

#[test]
fn clock_times_for_at_and_span_give_the_same_sheet_as_seconds() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let (t, id) = synthetic_recording(&paths);
    let secs = t.run(&["frames", "--recording", &id, "--at", "9", "--span", "12", "--tiles", "6"]).ok();
    let clock = t.run(&["frames", "--recording", &id, "--at", "0:09", "--span", "0:12", "--tiles", "6"]).ok();
    assert_eq!(clock["cached"], true, "same cache key as the seconds form: {clock}");
    assert_eq!(tiles(&secs), tiles(&clock));
    assert_eq!(path_of(&secs), path_of(&clock));
}
