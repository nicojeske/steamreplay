//! The gag video of a running gag: what it is made from, where it goes, when it is out of date
//! and what an upload of it says.

use std::path::Path;

use steamreplay_core::error::AppError;
use steamreplay_core::gag_video;
use steamreplay_core::highlights::{self, GagDraft, Segment, Status, Suggestion, TitledSegments};

const ID: &str = "1/bg/clip_1";
const AT: &str = "2026-10-16T10:00:00+02:00";

fn suggestion(start_s: f64) -> Suggestion {
    let value = serde_json::json!({
        "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": format!("Titel {start_s}"),
        "reason": "Grund", "rank": 3
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

/// Records h1..h4 starting at 100, 300, 500 and 700 s, in a gag "Claw" of h3, h1 and h4 (member
/// order is not time order), and h2 outside it.
fn with_gag(dir: &Path) -> String {
    let batch: Vec<Suggestion> = (0..4).map(|n| suggestion(100.0 + 200.0 * f64::from(n))).collect();
    let draft = GagDraft {
        title: "Nico vs. Claw".to_owned(),
        reason: "Kehrt wieder".to_owned(),
        members: ["h3", "h1", "h4"].map(str::to_owned).to_vec(),
    };
    highlights::add_suggestions(dir, ID, 0.0, "opus", AT, &batch, false).unwrap();
    highlights::add_suggestions_and_gags(dir, ID, 0.0, "opus", AT, &[], &[draft], true).unwrap().gags.remove(0).id
}

/// Keeps record `id` with a clip file of `bytes` and `people`.
fn keep(dir: &Path, id: &str, people: &[&str], bytes: &[u8]) {
    // The records start 200 s apart, h1 at 100 s.
    let start_s = 200.0 * id[1..].parse::<f64>().unwrap() - 100.0;
    let saved =
        TitledSegments { segments: vec![Segment { start_s, end_s: start_s + 20.0 }], title: format!("Clip {id}") };
    let people: Vec<String> = people.iter().map(|p| (*p).to_owned()).collect();
    highlights::approve(dir, ID, 0.0, id, Status::Suggested, &saved, &people, |clip| {
        std::fs::write(clip.out, bytes).map_err(|e| AppError::io(clip.out.display(), e))
    })
    .unwrap();
}

fn names(paths: &[std::path::PathBuf]) -> Vec<String> {
    paths.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect()
}

#[test]
fn the_video_is_made_of_the_kept_members_clips_in_time_order() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h4", &[], b"4");
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    // A kept record outside the gag is not part of it.
    keep(dir.path(), "h2", &[], b"2");
    let plan = gag_video::plan(dir.path(), ID, &gag).unwrap();
    assert_eq!(plan.members, ["h1", "h3", "h4"]);
    assert_eq!(names(&plan.clips), ["1__bg__clip_1.h1.mp4", "1__bg__clip_1.h3.mp4", "1__bg__clip_1.h4.mp4"]);

    // A member that is not kept any more is not part of it either.
    highlights::unapprove(dir.path(), ID, 0.0, "h3").unwrap();
    let plan = gag_video::plan(dir.path(), ID, &gag).unwrap();
    assert_eq!(plan.members, ["h1", "h4"]);
    assert_eq!(names(&plan.clips), ["1__bg__clip_1.h1.mp4", "1__bg__clip_1.h4.mp4"]);
}

#[test]
fn the_video_goes_next_to_the_clips_named_after_the_recording_and_the_gag() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    let plan = gag_video::plan(dir.path(), ID, &gag).unwrap();
    assert_eq!(plan.out, dir.path().join("highlights").join("clips").join("1__bg__clip_1.g1.mp4"));
    assert_eq!(plan.title, "Nico vs. Claw");
}

#[test]
fn a_gag_with_fewer_than_two_kept_members_has_no_video_to_make() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    assert!(matches!(gag_video::plan(dir.path(), ID, &gag), Err(AppError::Conflict(_))));
    keep(dir.path(), "h1", &[], b"1");
    let err = gag_video::plan(dir.path(), ID, &gag).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert!(matches!(gag_video::plan(dir.path(), ID, "g9"), Err(AppError::NotFound(_))));
}

#[test]
fn a_missing_clip_fails_the_plan_naming_the_member() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    std::fs::remove_file(highlights::clip_path(dir.path(), ID, "h3")).unwrap();
    let err = gag_video::plan(dir.path(), ID, &gag).unwrap_err();
    let AppError::NotFound(message) = err else { panic!("{err:?}") };
    assert!(message.contains("Clip h3") && message.contains("h3"), "{message}");
}

/// The gag's video as made: its file written, and recorded on the gag.
fn make(dir: &Path, gag: &str) {
    let plan = gag_video::plan(dir, ID, gag).unwrap();
    std::fs::write(&plan.out, b"video").unwrap();
    highlights::record_gag_video(dir, ID, gag, &plan.out, &plan.members, plan.start_s).unwrap();
}

fn stale(dir: &Path) -> Vec<String> {
    highlights::list(dir, ID, 0.0).unwrap().stale_gag_videos
}

/// Sets the modified time of `path` to `secs` seconds after the epoch.
fn touch(path: &Path, secs: u64) {
    let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
    std::fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
}

#[test]
fn a_video_made_from_the_current_kept_members_is_not_stale_until_they_change() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    // No video yet: nothing to be out of date.
    assert!(stale(dir.path()).is_empty());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    make(dir.path(), &gag);
    let listed = &highlights::list(dir.path(), ID, 0.0).unwrap().gags[0];
    let file_name = highlights::clip_path(dir.path(), ID, &gag).file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(listed.video.as_deref(), Some(file_name.as_str()));
    assert!(stale(dir.path()).is_empty());

    // Another member kept: the video lacks it.
    keep(dir.path(), "h4", &[], b"4");
    assert_eq!(stale(dir.path()), std::slice::from_ref(&gag));
    make(dir.path(), &gag);
    assert!(stale(dir.path()).is_empty());

    // A member un-kept: the video has a clip that is gone.
    highlights::unapprove(dir.path(), ID, 0.0, "h4").unwrap();
    assert_eq!(stale(dir.path()), std::slice::from_ref(&gag));
    make(dir.path(), &gag);
    assert!(stale(dir.path()).is_empty());

    // A member approved again: its clip is newer than the video.
    let video = highlights::clip_path(dir.path(), ID, &gag);
    touch(&highlights::clip_path(dir.path(), ID, "h3"), 500);
    touch(&highlights::clip_path(dir.path(), ID, "h1"), 500);
    touch(&video, 1_000);
    assert!(stale(dir.path()).is_empty());
    touch(&highlights::clip_path(dir.path(), ID, "h1"), 2_000);
    assert_eq!(stale(dir.path()), std::slice::from_ref(&gag));
    touch(&video, 3_000);
    assert!(stale(dir.path()).is_empty());

    // A video file that is gone is made again.
    std::fs::remove_file(&video).unwrap();
    assert_eq!(stale(dir.path()), [gag]);
}

#[test]
fn a_video_is_as_up_to_date_after_the_undo_of_an_un_approve_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    make(dir.path(), &gag);
    for id in ["h1", "h3"] {
        touch(&highlights::clip_path(dir.path(), ID, id), 500);
    }
    touch(&highlights::clip_path(dir.path(), ID, &gag), 1_000);
    assert!(stale(dir.path()).is_empty());

    let unapproved = highlights::unapprove(dir.path(), ID, 0.0, "h3").unwrap();
    assert_eq!(stale(dir.path()), std::slice::from_ref(&gag));
    highlights::undo_unapprove(dir.path(), ID, 0.0, &unapproved).unwrap();
    assert!(stale(dir.path()).is_empty());
}

#[test]
fn making_the_video_again_drops_the_link_of_the_one_it_replaces() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    make(dir.path(), &gag);
    highlights::record_gag_upload(dir.path(), ID, &gag, "http://fireshare/w/abc").unwrap();
    assert_eq!(
        highlights::list(dir.path(), ID, 0.0).unwrap().gags[0].fireshare_url.as_deref(),
        Some("http://fireshare/w/abc")
    );
    make(dir.path(), &gag);
    assert_eq!(highlights::list(dir.path(), ID, 0.0).unwrap().gags[0].fireshare_url, None);
}

#[test]
fn an_upload_is_titled_like_the_gag_and_tags_everyone_on_its_kept_members_once() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h4", &["Jonas", "Nico"], b"4");
    keep(dir.path(), "h1", &["Nico", "Anna"], b"1");
    keep(dir.path(), "h3", &[], b"3");
    // Someone tagged on a record outside the gag is not on the video.
    keep(dir.path(), "h2", &["Outsider"], b"2");
    make(dir.path(), &gag);
    let details = gag_video::upload_details(dir.path(), ID, &gag).unwrap();
    assert_eq!(details.title, "Nico vs. Claw");
    assert_eq!(details.people, ["Nico", "Anna", "Jonas"]);
    assert_eq!(details.video, highlights::clip_path(dir.path(), ID, &gag));
    assert_eq!(details.reason, "Kehrt wieder");
}

/// Where the video of `gag` starts, as an upload of it says.
fn start(dir: &Path, gag: &str) -> Option<f64> {
    gag_video::upload_details(dir, ID, gag).unwrap().start_s
}

/// Approves `id` again, which starts at `start_s` now.
fn keep_at(dir: &Path, id: &str, start_s: f64) {
    let segments = vec![Segment { start_s, end_s: start_s + 20.0 }];
    let saved = TitledSegments { segments, title: "Anders".to_owned() };
    highlights::approve(dir, ID, 0.0, id, Status::Ignored, &saved, &[], |clip| {
        std::fs::write(clip.out, b"new").map_err(|e| AppError::io(clip.out.display(), e))
    })
    .unwrap();
}

#[test]
fn a_video_starts_where_its_first_member_did_when_it_was_made() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    for id in ["h1", "h3", "h4"] {
        keep(dir.path(), id, &[], b"clip");
    }
    make(dir.path(), &gag);
    assert_eq!(start(dir.path(), &gag), Some(100.0));

    // The video stays the one that was made, whatever becomes of its members and the gag.
    highlights::unapprove(dir.path(), ID, 0.0, "h1").unwrap();
    assert_eq!(start(dir.path(), &gag), Some(100.0));
    keep_at(dir.path(), "h1", 110.0);
    assert_eq!(start(dir.path(), &gag), Some(100.0));
    highlights::remove_gag_member(dir.path(), ID, &gag, "h1").unwrap();
    let deleted = highlights::list(dir.path(), ID, 0.0).unwrap().gags.remove(0);
    highlights::delete_gag(dir.path(), ID, &gag).unwrap();
    highlights::restore_gag(dir.path(), ID, &deleted).unwrap();
    assert_eq!(start(dir.path(), &gag), Some(100.0));

    make(dir.path(), &gag);
    assert_eq!(start(dir.path(), &gag), Some(500.0));
}

/// Takes what the file says about where videos start out of it: an earlier version didn't store it.
fn forget_starts(dir: &Path) {
    let path = highlights::path(dir, ID);
    let text = std::fs::read_to_string(&path).unwrap();
    let old = text.replace(",\"videoStartS\":100.0", "");
    assert_ne!(text, old, "no start was stored");
    std::fs::write(&path, old).unwrap();
}

#[test]
fn a_video_from_an_earlier_version_starts_where_its_first_member_does_unless_that_has_changed() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    make(dir.path(), &gag);
    forget_starts(dir.path());
    assert_eq!(start(dir.path(), &gag), Some(100.0));

    highlights::unapprove(dir.path(), ID, 0.0, "h1").unwrap();
    assert_eq!(start(dir.path(), &gag), Some(100.0));
    keep_at(dir.path(), "h1", 110.0);
    touch(&highlights::clip_path(dir.path(), ID, &gag), 1_000);
    assert_eq!(start(dir.path(), &gag), None, "approved again after the video was made");
    highlights::restore(dir.path(), ID, 0.0, "h1", None).unwrap();
    assert_eq!(start(dir.path(), &gag), None, "among the suggestions with the range it had there");
}

#[test]
fn where_a_video_starts_is_unknown_while_the_file_is_in_video_time() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    let path = highlights::path(dir.path(), ID);
    let text = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, text.replace("\"version\": 3", "\"version\": 2")).unwrap();
    make(dir.path(), &gag);
    assert_eq!(start(dir.path(), &gag), None);
}

#[test]
fn a_gag_without_a_video_file_has_nothing_to_upload() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    assert!(matches!(gag_video::upload_details(dir.path(), ID, &gag), Err(AppError::Conflict(_))));
    make(dir.path(), &gag);
    std::fs::remove_file(highlights::clip_path(dir.path(), ID, &gag)).unwrap();
    assert!(matches!(gag_video::upload_details(dir.path(), ID, &gag), Err(AppError::Conflict(_))));
}

#[test]
fn a_video_stored_as_a_full_path_by_an_earlier_version_is_found_by_its_file_name() {
    let dir = tempfile::tempdir().unwrap();
    let gag = with_gag(dir.path());
    keep(dir.path(), "h1", &[], b"1");
    keep(dir.path(), "h3", &[], b"3");
    make(dir.path(), &gag);
    let file_name = highlights::clip_path(dir.path(), ID, &gag).file_name().unwrap().to_str().unwrap().to_owned();
    let path = highlights::path(dir.path(), ID);
    let text = std::fs::read_to_string(&path).unwrap();
    let old =
        text.replace(&format!("\"video\":\"{file_name}\""), &format!("\"video\":\"/elsewhere/clips/{file_name}\""));
    assert_ne!(text, old, "the stored name was not found");
    std::fs::write(&path, old).unwrap();
    assert!(stale(dir.path()).is_empty());
    assert_eq!(gag_video::upload_details(dir.path(), ID, &gag).unwrap().video.file_name().unwrap(), file_name.as_str());
}
