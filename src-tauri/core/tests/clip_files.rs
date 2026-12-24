//! Finding the file behind a kept highlight or a gag's video. No recording exists in these tests, as
//! when Steam has deleted it.

use std::path::{Path, PathBuf};

use steamreplay_core::clip_files::{self, ClipOf};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{self, GagDraft, Segment, Status, Suggestion, TitledSegments};

const ID: &str = "1/bg/clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";

/// Suggestions h1 to h3, of which h1 and h2 are the gag g1, "Der Hut".
fn gathered(dir: &Path) {
    let batch: Vec<Suggestion> = [100.0, 500.0, 900.0]
        .iter()
        .map(|start_s| {
            let value = serde_json::json!({
                "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": format!("Titel {start_s}"),
                "reason": "Grund", "rank": 3
            });
            Suggestion::from_json(&value, 3600.0).unwrap()
        })
        .collect();
    let draft = GagDraft {
        title: "Der Hut".to_owned(),
        reason: "Kehrt wieder".to_owned(),
        members: ["h1", "h2"].map(str::to_owned).to_vec(),
    };
    highlights::add_suggestions(dir, ID, "opus", AT, &batch, false).unwrap();
    highlights::add_suggestions_and_gags(dir, ID, "opus", AT, &[], &[draft], true).unwrap();
}

/// Keeps h1 as "Überlebt".
fn keep_h1(dir: &Path) {
    let saved =
        TitledSegments { segments: vec![Segment { start_s: 100.0, end_s: 120.0 }], title: "Überlebt".to_owned() };
    highlights::approve(dir, ID, "h1", Status::Suggested, &saved, &[], |clip| {
        std::fs::write(clip.out, b"clip").map_err(|e| AppError::io(clip.out.display(), e))
    })
    .unwrap();
}

fn highlight(dir: &Path, id: &str) -> AppResult<PathBuf> {
    clip_files::find(dir, ID, &ClipOf::Highlight(id.to_owned()))
}

fn gag(dir: &Path, id: &str) -> AppResult<PathBuf> {
    clip_files::find(dir, ID, &ClipOf::Gag(id.to_owned()))
}

fn clips(dir: &Path) -> PathBuf {
    dir.join("highlights").join("clips")
}

#[test]
fn a_kept_highlight_is_found_by_its_id() {
    let dir = tempfile::tempdir().unwrap();
    gathered(dir.path());
    keep_h1(dir.path());
    assert_eq!(highlight(dir.path(), "h1").unwrap(), clips(dir.path()).join("1__bg__clip_1.h1.mp4"));
}

#[test]
fn a_highlight_whose_clip_is_gone_is_named() {
    let dir = tempfile::tempdir().unwrap();
    gathered(dir.path());
    keep_h1(dir.path());
    std::fs::remove_file(clips(dir.path()).join("1__bg__clip_1.h1.mp4")).unwrap();
    let err = highlight(dir.path(), "h1").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert_eq!(err.to_string(), "The clip of “Überlebt” is gone or its drive is not connected");
}

#[test]
fn an_un_approved_highlight_is_no_longer_kept_rather_than_gone() {
    let dir = tempfile::tempdir().unwrap();
    gathered(dir.path());
    keep_h1(dir.path());
    let unapproved = highlights::unapprove(dir.path(), ID, "h1").unwrap();
    let err = highlight(dir.path(), "h1").unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(err.to_string(), "“Überlebt” is not kept, so it has no clip");

    highlights::undo_unapprove(dir.path(), ID, &unapproved).unwrap();
    assert!(highlight(dir.path(), "h1").unwrap().is_file());
}

#[test]
fn an_unknown_highlight_or_gag_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(highlight(dir.path(), "h1"), Err(AppError::NotFound(_))), "no highlights file at all");
    gathered(dir.path());
    assert!(matches!(highlight(dir.path(), "h9"), Err(AppError::NotFound(_))));
    assert!(matches!(gag(dir.path(), "g9"), Err(AppError::NotFound(_))));
}

#[test]
fn a_gags_video_is_found_also_when_it_is_out_of_date() {
    let dir = tempfile::tempdir().unwrap();
    gathered(dir.path());
    let err = gag(dir.path(), "g1").unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(err.to_string(), "“Der Hut” has no video yet");

    let video = clips(dir.path()).join("1__bg__clip_1.g1.mp4");
    std::fs::create_dir_all(clips(dir.path())).unwrap();
    std::fs::write(&video, b"video").unwrap();
    // None of its members is kept, so it is out of date.
    highlights::record_gag_video(dir.path(), ID, "g1", &video, &["h1".to_owned(), "h2".to_owned()]).unwrap();
    assert_eq!(highlights::list(dir.path(), ID).unwrap().stale_gag_videos, ["g1"]);
    assert_eq!(gag(dir.path(), "g1").unwrap(), video);

    std::fs::remove_file(&video).unwrap();
    let err = gag(dir.path(), "g1").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert_eq!(err.to_string(), "The video of “Der Hut” is gone or its drive is not connected");
}
