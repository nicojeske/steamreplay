//! What the app shows of a recording's exported clips, through `exports::list` and `exports::record`.

use std::path::PathBuf;

use steamreplay_core::error::AppError;
use steamreplay_core::exports::{self, ExportModeKind, ExportedClip};

const ID: &str = "115461900/bg/bg_1445790_20261015_210120";

fn clip(file: &str, in_s: f64) -> ExportedClip {
    ExportedClip {
        path: PathBuf::from(file),
        name: Some(format!("Clip {file}")),
        in_s,
        out_s: in_s + 12.5,
        mode: ExportModeKind::Precise,
        size_bytes: 1_234_567,
        finished_at: "2026-12-12T20:15:00+01:00".to_owned(),
        fireshare_url: Some("https://fireshare.example/w/abc".to_owned()),
    }
}

#[test]
fn a_recording_without_a_file_has_no_clips() {
    let dir = tempfile::tempdir().unwrap();
    assert!(exports::list(dir.path(), ID).unwrap().is_empty());
}

#[test]
fn recorded_clips_are_listed_back_in_time_order_with_all_fields() {
    let dir = tempfile::tempdir().unwrap();
    let late = clip("late.mp4", 300.0);
    let early = ExportedClip { name: None, fireshare_url: None, mode: ExportModeKind::Fast, ..clip("early.mp4", 10.0) };
    exports::record(dir.path(), ID, &late).unwrap();
    exports::record(dir.path(), ID, &early).unwrap();
    assert_eq!(exports::list(dir.path(), ID).unwrap(), [early, late]);
}

#[test]
fn a_clip_written_by_this_version_round_trips() {
    let dir = tempfile::tempdir().unwrap();
    let c = clip("a.mp4", 42.25);
    exports::record(dir.path(), ID, &c).unwrap();
    assert_eq!(exports::list(dir.path(), ID).unwrap(), [c]);
}

#[test]
fn nothing_is_dropped_however_many_clips_there_are() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..50 {
        exports::record(dir.path(), ID, &clip(&format!("{i}.mp4"), f64::from(i))).unwrap();
    }
    assert_eq!(exports::list(dir.path(), ID).unwrap().len(), 50);
}

#[test]
fn recordings_keep_their_clips_apart() {
    let dir = tempfile::tempdir().unwrap();
    let other = "115461900/clip/clip_1623730_20261010_164846";
    exports::record(dir.path(), ID, &clip("a.mp4", 1.0)).unwrap();
    exports::record(dir.path(), other, &clip("b.mp4", 2.0)).unwrap();
    assert_eq!(exports::list(dir.path(), ID).unwrap(), [clip("a.mp4", 1.0)]);
    assert_eq!(exports::list(dir.path(), other).unwrap(), [clip("b.mp4", 2.0)]);
}

#[test]
fn setting_a_link_by_path_shows_in_the_listing_and_leaves_other_clips_alone() {
    let dir = tempfile::tempdir().unwrap();
    let a = ExportedClip { fireshare_url: None, ..clip("a.mp4", 1.0) };
    let b = ExportedClip { fireshare_url: None, ..clip("b.mp4", 2.0) };
    exports::record(dir.path(), ID, &a).unwrap();
    exports::record(dir.path(), ID, &b).unwrap();
    exports::set_link(dir.path(), ID, &PathBuf::from("b.mp4"), "https://fireshare.example/w/xyz").unwrap();
    let b_linked = ExportedClip { fireshare_url: Some("https://fireshare.example/w/xyz".to_owned()), ..b };
    assert_eq!(exports::list(dir.path(), ID).unwrap(), [a, b_linked]);
}

#[test]
fn setting_a_link_for_an_unknown_path_is_a_no_op() {
    let dir = tempfile::tempdir().unwrap();
    exports::set_link(dir.path(), ID, &PathBuf::from("nope.mp4"), "https://x").unwrap();
    assert!(!exports::path(dir.path(), ID).exists());
    let a = ExportedClip { fireshare_url: None, ..clip("a.mp4", 1.0) };
    exports::record(dir.path(), ID, &a).unwrap();
    exports::set_link(dir.path(), ID, &PathBuf::from("nope.mp4"), "https://x").unwrap();
    assert_eq!(exports::list(dir.path(), ID).unwrap(), [a]);
}

#[test]
fn a_corrupt_or_newer_file_is_an_error_and_stays_as_it_is() {
    for content in ["{ not json", r#"{"version": 2, "clips": []}"#] {
        let dir = tempfile::tempdir().unwrap();
        let path = exports::path(dir.path(), ID);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        let err = exports::list(dir.path(), ID).err().unwrap();
        assert!(matches!(err, AppError::Parse(_)), "{err:?}");
        let err = exports::record(dir.path(), ID, &clip("a.mp4", 1.0)).err().unwrap();
        assert!(matches!(err, AppError::Parse(_)), "{err:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
    }
}
