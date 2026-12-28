//! The Clip ledger: exported Clips and their share links, through `ledger`'s interface on a temporary
//! data folder. The per-Recording export logs are its only store.

use std::path::{Path, PathBuf};

use serde_json::json;
use steamreplay_core::error::AppError;
use steamreplay_core::highlights::{self, ClipRequest, Segment, Status, Suggestion, TitledSegments};
use steamreplay_core::ledger::{
    self, EncodeOpts, ExportModeKind, ExportedClip, Quality, RECENT_LIMIT, UploadKind, UploadedClip, VideoCodec,
};

const BG: &str = "115461900/bg/bg_1445790_20261015_210120";
const CLIP: &str = "115461900/clip/clip_1623730_20261010_164846";
const AT: &str = "2026-10-16T10:00:00+02:00";
const URL: &str = "https://fireshare.example/w/";

fn clip(file: &str, in_s: f64) -> ExportedClip {
    ExportedClip {
        path: PathBuf::from(file),
        name: Some(format!("Clip {file}")),
        game_name: "Deep Rock".to_owned(),
        in_s,
        out_s: in_s + 12.5,
        segments: vec![Segment { start_s: in_s, end_s: in_s + 12.5 }],
        mode: ExportModeKind::Precise,
        preset: None,
        opts: None,
        has_tracks: false,
        tracks_unreadable: false,
        size_bytes: 1_234_567,
        finished_at: "2026-12-12T20:15:00+01:00".to_owned(),
        fireshare_url: Some("https://fireshare.example/w/abc".to_owned()),
        upload_title: None,
        removed_from_recent: false,
    }
}

/// A clip finished `minute` minutes past 12:00 on 2026-12-12 (UTC).
fn finished(file: &str, minute: u32) -> ExportedClip {
    ExportedClip { finished_at: format!("2026-12-12T12:{minute:02}:00+00:00"), ..clip(file, f64::from(minute)) }
}

fn unlinked(file: &str, in_s: f64) -> ExportedClip {
    ExportedClip { fireshare_url: None, ..clip(file, in_s) }
}

fn paths(entries: &[ledger::RecentEntry]) -> Vec<String> {
    entries.iter().map(|e| e.entry.path.to_string_lossy().into_owned()).collect()
}

/// Writes `content` where the export log of `id` lives.
fn write_log(data: &Path, id: &str, content: &str) -> PathBuf {
    let path = ledger::log_path(data, id);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, content).unwrap();
    path
}

// --- Where a Clip starts ----------------------------------------------------------------------

#[test]
fn a_clips_start_counts_from_its_recordings_start_with_or_without_naming_the_recording() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &clip("other.mp4", 3.0)).unwrap();
    // 100 s of footage were gone when it was exported; the first of its segments counts.
    let segments = vec![Segment { start_s: 5.0, end_s: 7.0 }, Segment { start_s: 9.0, end_s: 17.5 }];
    ledger::record(dir.path(), CLIP, 100.0, &ExportedClip { segments, ..clip("a.mp4", 5.0) }).unwrap();
    let start = |file: &str, recording| ledger::start_of(dir.path(), Path::new(file), recording);
    let found = Some(ledger::ClipStart { recording: CLIP.to_owned(), start_s: 105.0 });
    assert_eq!(start("a.mp4", Some(CLIP)), found);
    assert_eq!(start("a.mp4", None), found);
    assert_eq!(start("b.mp4", None), None);
    assert_eq!(start("b.mp4", Some(BG)), None);
}

#[test]
fn the_start_of_a_file_exported_to_again_is_that_of_the_newest_clip() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &finished("same.mp4", 2)).unwrap();
    ledger::record(dir.path(), CLIP, 0.0, &finished("same.mp4", 7)).unwrap();
    ledger::record(dir.path(), BG, 0.0, &finished("same.mp4", 4)).unwrap();
    let start = ledger::start_of(dir.path(), Path::new("same.mp4"), None).unwrap();
    assert_eq!((start.recording.as_str(), start.start_s), (CLIP, 7.0));
}

#[test]
fn a_clips_start_is_unknown_in_a_log_that_is_still_in_video_time_or_cannot_be_read() {
    let dir = tempfile::tempdir().unwrap();
    let old = json!({"version": 1, "clips": [clip("a.mp4", 5.0)]});
    write_log(dir.path(), BG, &old.to_string());
    write_log(dir.path(), CLIP, "{ broken");
    for recording in [None, Some(BG), Some(CLIP)] {
        assert_eq!(ledger::start_of(dir.path(), Path::new("a.mp4"), recording), None, "{recording:?}");
    }
}

// --- Recording a Clip ------------------------------------------------------------------------

#[test]
fn a_joined_clip_keeps_its_segments_and_one_logged_without_them_has_one() {
    let dir = tempfile::tempdir().unwrap();
    // As v0.10.3 wrote it.
    let before = json!({"version": 1, "clips": [{
        "path": "old.mp4", "gameName": "Deep Rock", "inS": 5.0, "outS": 9.5, "mode": "precise", "preset": "original",
        "sizeBytes": 77, "finishedAt": "2026-12-20T18:00:00+01:00", "removedFromRecent": false,
    }]});
    write_log(dir.path(), BG, &before.to_string());
    let segments = vec![Segment { start_s: 20.0, end_s: 24.0 }, Segment { start_s: 30.0, end_s: 32.5 }];
    let joined = ExportedClip { segments: segments.clone(), ..clip("joined.mp4", 20.0) };
    ledger::record(dir.path(), BG, 0.0, &joined).unwrap();
    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(clips.iter().find(|c| c.path == joined.path), Some(&joined));
    let old = clips.iter().find(|c| c.path == Path::new("old.mp4")).unwrap();
    assert_eq!(old.segments, [Segment { start_s: 5.0, end_s: 9.5 }]);
    assert_eq!((old.in_s, old.out_s), (5.0, 9.5));
}

#[test]
fn a_clip_keeps_its_encode_options_and_one_logged_without_them_has_none() {
    let dir = tempfile::tempdir().unwrap();
    // As v0.10.3 wrote it.
    let before = json!({"version": 1, "clips": [{
        "path": "old.mp4", "gameName": "Deep Rock", "inS": 5.0, "outS": 9.5, "mode": "precise", "preset": "original",
        "sizeBytes": 77, "finishedAt": "2026-12-20T18:00:00+01:00", "removedFromRecent": false,
    }]});
    let log = write_log(dir.path(), BG, &before.to_string());
    let opts = EncodeOpts {
        codec: VideoCodec::H264,
        max_height: Some(720),
        fps: Some(60),
        crop_16x9: true,
        target: Quality::MaxSizeMb { mb: 10 },
    };
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { opts: Some(opts), ..clip("new.mp4", 20.0) }).unwrap();

    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(clips.iter().map(|c| c.opts).collect::<Vec<_>>(), [None, Some(opts)]);
    let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(log).unwrap()).unwrap();
    assert_eq!(
        stored["clips"][1]["opts"],
        json!({"codec": "h264", "maxHeight": 720, "fps": 60, "crop16x9": true, "target": {"kind": "maxSizeMb", "mb": 10}})
    );
    // The old entry is written back as it was, without options.
    assert!(stored["clips"][0].get("opts").is_none(), "{stored}");
}

#[test]
fn a_clip_logged_with_track_volumes_keeps_everything_but_them() {
    let dir = tempfile::tempdir().unwrap();
    // As v0.17.0 wrote it.
    let before = json!({"version": 1, "clips": [{
        "path": "quiet.mp4", "name": "Clip quiet.mp4", "gameName": "Deep Rock", "inS": 5.0, "outS": 17.5,
        "segments": [{"startS": 5.0, "endS": 17.5}], "mode": "precise",
        "tracks": {"game": 0, "mic": 100, "voice": 60, "other": 100},
        "sizeBytes": 1_234_567, "finishedAt": "2026-12-12T20:15:00+01:00",
        "fireshareUrl": "https://fireshare.example/w/abc", "removedFromRecent": false,
    }]});
    write_log(dir.path(), BG, &before.to_string());
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [clip("quiet.mp4", 5.0)]);
}

/// An entry from before Clips had Tracks beside a new export of the same selection.
#[test]
fn a_clip_says_whether_it_has_tracks_and_one_that_does_not_say_has_none() {
    let dir = tempfile::tempdir().unwrap();
    let old = clip("old.mp4", 5.0);
    ledger::record(dir.path(), BG, 0.0, &old).unwrap();
    let log = ledger::log_path(dir.path(), BG);
    let mut stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&log).unwrap()).unwrap();
    stored["clips"][0].as_object_mut().unwrap().remove("hasTracks").unwrap();
    write_log(dir.path(), BG, &stored.to_string());

    let new = ExportedClip { has_tracks: true, ..clip("new.mp4", 5.0) };
    ledger::record(dir.path(), BG, 0.0, &new).unwrap();
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [old, new]);
}

#[test]
fn the_clips_with_their_files_include_hidden_ones_and_say_which_are_there() {
    let dir = tempfile::tempdir().unwrap();
    let there = dir.path().join("there.mp4");
    std::fs::write(&there, b"clip").unwrap();
    let hidden = ExportedClip { path: there.clone(), removed_from_recent: true, ..clip("x", 1.0) };
    let gone = ExportedClip { path: dir.path().join("gone.mp4"), ..clip("x", 2.0) };
    ledger::record(dir.path(), BG, 0.0, &hidden).unwrap();
    ledger::record(dir.path(), BG, 0.0, &gone).unwrap();
    ledger::record(dir.path(), CLIP, 0.0, &clip("other.mp4", 3.0)).unwrap();

    let got = ledger::clips_with_files(dir.path(), BG, 0.0).unwrap();
    assert_eq!(got.iter().map(|e| (&e.entry, e.exists)).collect::<Vec<_>>(), [(&hidden, true), (&gone, false)]);
    assert!(got.iter().all(|e| e.recording == BG));
}

#[test]
fn a_recording_without_a_log_has_no_clips() {
    let dir = tempfile::tempdir().unwrap();
    assert!(ledger::clips_of(dir.path(), BG, 0.0).unwrap().is_empty());
}

#[test]
fn recorded_clips_are_listed_back_in_time_order_with_all_fields() {
    let dir = tempfile::tempdir().unwrap();
    let late = clip("late.mp4", 300.0);
    let early = ExportedClip { name: None, fireshare_url: None, mode: ExportModeKind::Fast, ..clip("early.mp4", 10.0) };
    ledger::record(dir.path(), BG, 0.0, &late).unwrap();
    ledger::record(dir.path(), BG, 0.0, &early).unwrap();
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [early, late]);
}

#[test]
fn nothing_is_dropped_however_many_clips_there_are() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..50 {
        ledger::record(dir.path(), BG, 0.0, &clip(&format!("{i}.mp4"), f64::from(i))).unwrap();
    }
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap().len(), 50);
}

#[test]
fn recordings_keep_their_clips_apart() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &clip("a.mp4", 1.0)).unwrap();
    ledger::record(dir.path(), CLIP, 0.0, &clip("b.mp4", 2.0)).unwrap();
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [clip("a.mp4", 1.0)]);
    assert_eq!(ledger::clips_of(dir.path(), CLIP, 0.0).unwrap(), [clip("b.mp4", 2.0)]);
}

#[test]
fn a_log_written_before_game_names_and_the_recent_flag_still_loads() {
    let dir = tempfile::tempdir().unwrap();
    write_log(
        dir.path(),
        BG,
        r#"{"version":1,"clips":[{"path":"a.mp4","inS":1.0,"outS":2.0,"mode":"fast","sizeBytes":5,"finishedAt":"2026-12-12T20:15:00+01:00"}]}"#,
    );
    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(clips.len(), 1);
    assert_eq!(clips[0].game_name, "");
    assert_eq!((clips[0].mode, clips[0].preset), (ExportModeKind::Fast, None));
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["a.mp4"]);
    assert!(!clips[0].removed_from_recent);
}

// --- Attaching a share link -------------------------------------------------------------------

#[test]
fn a_link_attached_to_a_known_recording_shows_in_its_list_and_leaves_other_clips_alone() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (unlinked("a.mp4", 1.0), unlinked("b.mp4", 2.0));
    ledger::record(dir.path(), BG, 0.0, &a).unwrap();
    ledger::record(dir.path(), BG, 0.0, &b).unwrap();
    ledger::attach_link(dir.path(), Path::new("b.mp4"), Some(BG), "https://fireshare.example/w/xyz", None).unwrap();
    let b_linked = ExportedClip { fireshare_url: Some("https://fireshare.example/w/xyz".to_owned()), ..b };
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [a, b_linked]);
}

#[test]
fn a_link_attached_without_a_recording_finds_the_clip_in_its_own_logs() {
    let dir = tempfile::tempdir().unwrap();
    let in_bg = unlinked("a.mp4", 1.0);
    let in_clip = unlinked("b.mp4", 2.0);
    ledger::record(dir.path(), BG, 0.0, &in_bg).unwrap();
    ledger::record(dir.path(), CLIP, 0.0, &in_clip).unwrap();
    ledger::attach_link(dir.path(), Path::new("b.mp4"), None, "https://x/w/1", None).unwrap();
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [in_bg]);
    let linked = ExportedClip { fireshare_url: Some("https://x/w/1".to_owned()), ..in_clip };
    assert_eq!(ledger::clips_of(dir.path(), CLIP, 0.0).unwrap(), [linked]);
}

#[test]
fn a_link_for_an_unknown_path_is_a_no_op_with_or_without_a_recording() {
    let dir = tempfile::tempdir().unwrap();
    ledger::attach_link(dir.path(), Path::new("nope.mp4"), Some(BG), "https://x", None).unwrap();
    ledger::attach_link(dir.path(), Path::new("nope.mp4"), None, "https://x", None).unwrap();
    assert!(!ledger::log_path(dir.path(), BG).exists());
    let a = unlinked("a.mp4", 1.0);
    ledger::record(dir.path(), BG, 0.0, &a).unwrap();
    ledger::attach_link(dir.path(), Path::new("nope.mp4"), Some(BG), "https://x", None).unwrap();
    ledger::attach_link(dir.path(), Path::new("nope.mp4"), None, "https://x", None).unwrap();
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [a]);
}

#[test]
fn a_title_given_on_upload_is_stored_with_the_link_and_leaves_the_name_alone() {
    let dir = tempfile::tempdir().unwrap();
    let a = unlinked("a.mp4", 1.0);
    ledger::record(dir.path(), BG, 0.0, &a).unwrap();
    ledger::attach_link(dir.path(), Path::new("a.mp4"), Some(BG), "https://x/w/1", Some("  The big one ")).unwrap();
    let linked = ExportedClip {
        fireshare_url: Some("https://x/w/1".to_owned()),
        upload_title: Some("The big one".to_owned()),
        ..a
    };
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap(), [linked]);
    assert_eq!(ledger::uploaded(dir.path()).unwrap()[0].title, "The big one");
}

#[test]
fn an_upload_with_a_blank_title_keeps_the_title_the_clip_has() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &unlinked("a.mp4", 1.0)).unwrap();
    let attach = |title| ledger::attach_link(dir.path(), Path::new("a.mp4"), Some(BG), "https://x/w/1", title).unwrap();
    attach(Some(" "));
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap()[0].upload_title, None);
    attach(Some("First"));
    attach(None);
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap()[0].upload_title.as_deref(), Some("First"));
}

#[test]
fn a_log_without_upload_titles_reads_and_keeps_its_version() {
    let dir = tempfile::tempdir().unwrap();
    // As v0.12.0 wrote it.
    let before = json!({"version": 1, "clips": [{
        "path": "old.mp4", "name": "Ace", "gameName": "Deep Rock", "inS": 5.0, "outS": 9.5, "mode": "precise",
        "sizeBytes": 77, "finishedAt": "2026-12-20T18:00:00+01:00", "fireshareUrl": "https://x/w/1",
    }]});
    let log = write_log(dir.path(), BG, &before.to_string());
    assert_eq!(ledger::clips_of(dir.path(), BG, 0.0).unwrap()[0].upload_title, None);
    assert_eq!(ledger::uploaded(dir.path()).unwrap()[0].title, "Ace");

    ledger::record(dir.path(), BG, 0.0, &unlinked("new.mp4", 20.0)).unwrap();
    let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(log).unwrap()).unwrap();
    assert_eq!(stored["version"], 1);
    assert!(stored["clips"][0].get("uploadTitle").is_none(), "{stored}");
}

// --- Recent exports ---------------------------------------------------------------------------

#[test]
fn recent_is_the_newest_clips_of_all_recordings_newest_first_capped_at_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(RECENT_LIMIT, 20);
    // 25 clips over two recordings, finished at minutes 0..25 and recorded in a scrambled order.
    for i in 0..25_u32 {
        let minute = (i * 7) % 25;
        let id = if i % 2 == 0 { BG } else { CLIP };
        ledger::record(dir.path(), id, 0.0, &finished(&format!("m{minute}.mp4"), minute)).unwrap();
    }
    let expected: Vec<String> = (5..25).rev().map(|m| format!("m{m}.mp4")).collect();
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), expected);
}

#[test]
fn recent_orders_by_the_moment_not_by_the_text_of_the_time() {
    let dir = tempfile::tempdir().unwrap();
    // 12:00+02:00 is 10:00 UTC, which is earlier than 11:00+00:00 although its text sorts later.
    let earlier = ExportedClip { finished_at: "2026-12-12T12:00:00+02:00".to_owned(), ..clip("earlier.mp4", 1.0) };
    let later = ExportedClip { finished_at: "2026-12-12T11:00:00+00:00".to_owned(), ..clip("later.mp4", 2.0) };
    ledger::record(dir.path(), BG, 0.0, &earlier).unwrap();
    ledger::record(dir.path(), CLIP, 0.0, &later).unwrap();
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["later.mp4", "earlier.mp4"]);
}

#[test]
fn recent_in_video_time_is_by_the_offset_of_each_recording() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { in_s: 30.0, out_s: 40.0, ..finished("a.mp4", 1) }).unwrap();
    let times = |starts: &[(&str, f64)]| {
        let starts = starts.iter().map(|&(id, s)| (id.to_owned(), s)).collect();
        let entry = ledger::recent_at(dir.path(), &starts).unwrap().remove(0).entry;
        (entry.in_s, entry.out_s)
    };
    assert_eq!(times(&[]), (30.0, 40.0));
    assert_eq!(times(&[(BG, 9.0)]), (21.0, 31.0));
}

#[test]
fn recent_carries_the_game_and_link_and_whether_the_file_exists() {
    let dir = tempfile::tempdir().unwrap();
    let present = dir.path().join("here.mp4");
    std::fs::write(&present, b"mp4").unwrap();
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { path: present.clone(), ..finished("x", 2) }).unwrap();
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { path: dir.path().join("gone.mp4"), ..finished("x", 1) })
        .unwrap();
    let recent = ledger::recent(dir.path()).unwrap();
    assert_eq!(recent.len(), 2);
    assert!(recent[0].exists && recent[0].entry.path == present);
    assert_eq!(recent[0].entry.game_name, "Deep Rock");
    assert_eq!(recent[0].entry.fireshare_url.as_deref(), Some("https://fireshare.example/w/abc"));
    assert!(!recent[1].exists);
}

#[test]
fn a_recent_entry_names_the_recording_its_clip_is_from() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), "1/bg/bg_one", 0.0, &finished("a.mp4", 1)).unwrap();
    ledger::record(dir.path(), "1/clips/clip_two", 0.0, &finished("b.mp4", 2)).unwrap();

    let of: Vec<_> = ledger::recent(dir.path()).unwrap().into_iter().map(|r| r.recording).collect();
    assert_eq!(of, ["1/clips/clip_two", "1/bg/bg_one"]);
}

#[test]
fn exporting_to_the_same_file_again_shows_it_once_with_the_newest_entry() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { name: Some("old".to_owned()), ..finished("same.mp4", 1) })
        .unwrap();
    ledger::record(dir.path(), BG, 0.0, &ExportedClip { name: Some("new".to_owned()), ..finished("same.mp4", 2) })
        .unwrap();
    let recent = ledger::recent(dir.path()).unwrap();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].entry.name.as_deref(), Some("new"));
}

#[test]
fn removing_from_recent_hides_the_clip_there_but_keeps_it_in_its_recordings_list() {
    let dir = tempfile::tempdir().unwrap();
    for (id, file, minute) in [(BG, "a.mp4", 1), (CLIP, "b.mp4", 2), (BG, "c.mp4", 3)] {
        ledger::record(dir.path(), id, 0.0, &finished(file, minute)).unwrap();
    }
    ledger::remove_from_recent(dir.path(), Path::new("b.mp4")).unwrap();
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["c.mp4", "a.mp4"]);
    let kept = ledger::clips_of(dir.path(), CLIP, 0.0).unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].path, Path::new("b.mp4"));
    assert!(kept[0].removed_from_recent);
    // The Clip is also still an upload when it has a link.
    assert!(ledger::uploaded(dir.path()).unwrap().iter().any(|u| u.recording == CLIP));
}

#[test]
fn removing_a_clip_from_recent_shrinks_the_list_instead_of_pulling_an_older_clip_in() {
    let dir = tempfile::tempdir().unwrap();
    for minute in 0..=RECENT_LIMIT as u32 {
        ledger::record(dir.path(), BG, 0.0, &finished(&format!("c{minute}.mp4"), minute)).unwrap();
    }
    assert!(!paths(&ledger::recent(dir.path()).unwrap()).contains(&"c0.mp4".to_owned()));
    ledger::remove_from_recent(dir.path(), Path::new("c20.mp4")).unwrap();
    let recent = paths(&ledger::recent(dir.path()).unwrap());
    assert_eq!(recent.len(), RECENT_LIMIT - 1);
    assert!(!recent.contains(&"c0.mp4".to_owned()));
}

#[test]
fn removing_an_unknown_path_from_recent_is_a_no_op() {
    let dir = tempfile::tempdir().unwrap();
    ledger::remove_from_recent(dir.path(), Path::new("nope.mp4")).unwrap();
    assert!(!ledger::log_path(dir.path(), BG).exists());
}

#[test]
fn a_broken_log_does_not_hide_the_other_recordings_recent_clips() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &finished("ok.mp4", 1)).unwrap();
    let broken = write_log(dir.path(), CLIP, "{ not json");
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["ok.mp4"]);
    assert_eq!(std::fs::read_to_string(&broken).unwrap(), "{ not json");
}

// --- A broken or newer log is never overwritten -----------------------------------------------

#[test]
fn a_corrupt_or_newer_log_is_an_error_and_stays_as_it_is() {
    for content in ["{ not json", r#"{"version": 3, "clips": []}"#] {
        let dir = tempfile::tempdir().unwrap();
        let path = write_log(dir.path(), BG, content);
        let results = [
            ledger::clips_of(dir.path(), BG, 0.0).map(drop),
            ledger::record(dir.path(), BG, 0.0, &clip("a.mp4", 1.0)),
            ledger::attach_link(dir.path(), Path::new("a.mp4"), Some(BG), "https://x", None),
        ];
        for r in results {
            assert!(matches!(r, Err(AppError::Parse(_))), "{r:?}");
        }
        // Searching all logs for a clip skips the one it can't read.
        ledger::attach_link(dir.path(), Path::new("a.mp4"), None, "https://x", None).unwrap();
        ledger::remove_from_recent(dir.path(), Path::new("a.mp4")).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
    }
}

// --- Uploaded clips ---------------------------------------------------------------------------

fn suggestion(start_s: f64) -> Suggestion {
    let value = json!({
        "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": format!("Titel {start_s}"),
        "reason": "Grund", "rank": 3
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

/// Writes a file where the clip request says, as the real exporter does.
fn exporter(req: &ClipRequest) -> Result<(), AppError> {
    std::fs::write(req.out, b"mp4").unwrap();
    Ok(())
}

fn exported(file: &Path, name: Option<&str>, in_s: f64, link: Option<&str>) -> ExportedClip {
    ExportedClip {
        path: file.to_path_buf(),
        name: name.map(str::to_owned),
        in_s,
        fireshare_url: link.map(|l| format!("{URL}{l}")),
        ..clip("unused.mp4", in_s)
    }
}

#[test]
fn an_empty_data_dir_has_no_uploads() {
    let dir = tempfile::tempdir().unwrap();
    assert!(ledger::uploaded(dir.path()).unwrap().is_empty());
}

#[test]
fn uploaded_lists_linked_highlights_and_exports_of_every_recording_with_file_existence() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();

    // BG: a kept highlight with a link and its clip, one without a link, an ignored one that still has a link.
    let batch = [suggestion(100.0), suggestion(200.0), suggestion(300.0), suggestion(400.0)];
    let added = highlights::add_suggestions(data, BG, 0.0, "opus", AT, &batch, true).unwrap().added;
    let range = |s: f64, t: &str| TitledSegments {
        segments: vec![Segment { start_s: s, end_s: s + 20.0 }],
        title: t.to_owned(),
    };
    let kept_linked =
        highlights::approve(data, BG, 0.0, &added[0].id, Status::Suggested, &range(100.0, "Kept"), &[], exporter)
            .unwrap();
    highlights::record_upload(data, BG, 0.0, &added[0].id, &format!("{URL}hl1")).unwrap();
    highlights::approve(
        data,
        BG,
        0.0,
        &added[1].id,
        Status::Suggested,
        &range(200.0, "Kept, never uploaded"),
        &[],
        exporter,
    )
    .unwrap();
    // Un-approved after the upload: no clip any more, but the link remains.
    highlights::approve(data, BG, 0.0, &added[2].id, Status::Suggested, &range(300.0, "Un-approved"), &[], exporter)
        .unwrap();
    highlights::record_upload(data, BG, 0.0, &added[2].id, &format!("{URL}hl3")).unwrap();
    highlights::unapprove(data, BG, 0.0, &added[2].id).unwrap();
    // added[3] stays a pending suggestion: it has no link.

    // CLIP: another highlight whose clip file was deleted by hand.
    let other = highlights::add_suggestions(data, CLIP, 0.0, "opus", AT, &[suggestion(50.0)], true).unwrap().added;
    let gone =
        highlights::approve(data, CLIP, 0.0, &other[0].id, Status::Suggested, &range(50.0, "Gone"), &[], exporter)
            .unwrap();
    highlights::record_upload(data, CLIP, 0.0, &other[0].id, &format!("{URL}hl4")).unwrap();
    std::fs::remove_file(gone.clip.as_ref().unwrap()).unwrap();

    // Exports: one with a name and a file, one linked whose file is gone and has no name, one without link.
    let present = data.join("Export A.mp4");
    std::fs::write(&present, b"mp4").unwrap();
    ledger::record(data, BG, 0.0, &exported(&present, Some("Ace"), 10.0, Some("ex1"))).unwrap();
    ledger::record(data, BG, 0.0, &exported(&data.join("missing_clip.mp4"), None, 20.0, Some("ex2"))).unwrap();
    ledger::record(data, BG, 0.0, &exported(&present, Some("Not shared"), 30.0, None)).unwrap();

    let listed = ledger::uploaded(data).unwrap();
    let by_url = |tail: &str| {
        let url = format!("{URL}{tail}");
        listed.iter().find(|u| u.url == url).unwrap_or_else(|| panic!("no upload at {url} in {listed:?}"))
    };

    assert_eq!(listed.len(), 5, "{listed:?}");
    assert_eq!(
        by_url("hl1"),
        &UploadedClip {
            kind: UploadKind::Highlight,
            recording: BG.to_owned(),
            title: "Kept".to_owned(),
            clip_path: kept_linked.clip.as_ref().map(PathBuf::from),
            exists: true,
            url: format!("{URL}hl1"),
        }
    );
    assert_eq!(by_url("hl3").clip_path, None);
    assert!(!by_url("hl3").exists);
    assert_eq!(by_url("hl3").title, "Un-approved");
    assert_eq!(by_url("hl4").recording, CLIP);
    assert!(!by_url("hl4").exists, "the file is gone");
    assert!(by_url("hl4").clip_path.is_some());
    assert_eq!(
        by_url("ex1"),
        &UploadedClip {
            kind: UploadKind::Export,
            recording: BG.to_owned(),
            title: "Ace".to_owned(),
            clip_path: Some(present.clone()),
            exists: true,
            url: format!("{URL}ex1"),
        }
    );
    assert_eq!(by_url("ex2").title, "missing_clip.mp4");
    assert!(!by_url("ex2").exists);
}

#[test]
fn a_broken_file_does_not_hide_the_other_recordings_uploads() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let file = data.join("a.mp4");
    std::fs::write(&file, b"x").unwrap();
    ledger::record(data, BG, 0.0, &exported(&file, None, 1.0, Some("ok"))).unwrap();
    let broken = highlights::path(data, CLIP);
    std::fs::create_dir_all(broken.parent().unwrap()).unwrap();
    std::fs::write(&broken, "{ not json").unwrap();

    let listed = ledger::uploaded(data).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].url, format!("{URL}ok"));
    assert_eq!(std::fs::read_to_string(&broken).unwrap(), "{ not json");
}

#[test]
fn only_a_linked_clip_whose_file_exists_counts_as_an_uploaded_file() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let (shared, private, gone) = (data.join("shared.mp4"), data.join("private.mp4"), data.join("gone.mp4"));
    for f in [&shared, &private] {
        std::fs::write(f, b"x").unwrap();
    }
    ledger::record(data, BG, 0.0, &exported(&shared, None, 1.0, Some("a"))).unwrap();
    ledger::record(data, BG, 0.0, &exported(&private, None, 2.0, None)).unwrap();
    ledger::record(data, BG, 0.0, &exported(&gone, None, 3.0, Some("b"))).unwrap();
    assert!(ledger::is_uploaded_on_disk(data, &shared).unwrap());
    assert!(!ledger::is_uploaded_on_disk(data, &private).unwrap());
    assert!(!ledger::is_uploaded_on_disk(data, &gone).unwrap());
    assert!(!ledger::is_uploaded_on_disk(data, &data.join("other.mp4")).unwrap());
}

// --- The one-time import of the settings list `recentExports` -----------------------------------

fn legacy(path: &str, recording: Option<&str>, link: Option<&str>) -> serde_json::Value {
    json!({
        "path": path, "gameName": "Old Game", "inS": 5.0, "outS": 9.0, "mode": "fast", "sizeBytes": 77,
        "finishedAt": "2026-11-01T18:00:00+01:00", "fireshareUrl": link, "name": "Old name", "recording": recording,
    })
}

#[test]
fn the_import_adds_an_entry_whose_clip_is_missing_from_its_log() {
    let dir = tempfile::tempdir().unwrap();
    ledger::import_recent_exports(dir.path(), &json!([legacy("old.mp4", Some(BG), Some("https://x/w/1"))])).unwrap();
    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(
        clips,
        [ExportedClip {
            path: PathBuf::from("old.mp4"),
            name: Some("Old name".to_owned()),
            game_name: "Old Game".to_owned(),
            in_s: 5.0,
            out_s: 9.0,
            segments: vec![Segment { start_s: 5.0, end_s: 9.0 }],
            mode: ExportModeKind::Fast,
            preset: None,
            opts: None,
            has_tracks: false,
            tracks_unreadable: false,
            size_bytes: 77,
            finished_at: "2026-11-01T18:00:00+01:00".to_owned(),
            fireshare_url: Some("https://x/w/1".to_owned()),
            upload_title: None,
            removed_from_recent: false,
        }]
    );
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["old.mp4"]);
}

#[test]
fn the_import_drops_entries_without_a_recording() {
    let dir = tempfile::tempdir().unwrap();
    ledger::import_recent_exports(dir.path(), &json!([legacy("old.mp4", None, None)])).unwrap();
    assert!(ledger::recent(dir.path()).unwrap().is_empty());
    assert!(!dir.path().join("exports").exists());
}

#[test]
fn the_import_passes_game_name_and_link_on_to_a_clip_already_in_the_log() {
    let dir = tempfile::tempdir().unwrap();
    // Logged by an earlier version: no game name, no link.
    let logged = ExportedClip { game_name: String::new(), fireshare_url: None, ..clip("old.mp4", 5.0) };
    ledger::record(dir.path(), BG, 0.0, &logged).unwrap();
    ledger::import_recent_exports(dir.path(), &json!([legacy("old.mp4", Some(BG), Some("https://x/w/1"))])).unwrap();
    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(clips.len(), 1, "the clip is not added twice");
    assert_eq!(clips[0].game_name, "Old Game");
    assert_eq!(clips[0].fireshare_url.as_deref(), Some("https://x/w/1"));
    assert_eq!(clips[0].name, logged.name, "what the log already knows stays");
}

#[test]
fn the_import_keeps_what_the_log_already_has_and_can_run_twice() {
    let dir = tempfile::tempdir().unwrap();
    ledger::record(dir.path(), BG, 0.0, &clip("old.mp4", 5.0)).unwrap();
    let list = json!([legacy("old.mp4", Some(BG), Some("https://x/w/other")), legacy("new.mp4", Some(BG), None)]);
    ledger::import_recent_exports(dir.path(), &list).unwrap();
    ledger::import_recent_exports(dir.path(), &list).unwrap();
    let clips = ledger::clips_of(dir.path(), BG, 0.0).unwrap();
    assert_eq!(clips.len(), 2);
    let old = clips.iter().find(|c| c.path == Path::new("old.mp4")).unwrap();
    assert_eq!(old.game_name, "Deep Rock");
    assert_eq!(old.fireshare_url.as_deref(), Some("https://fireshare.example/w/abc"));
}

#[test]
fn the_import_skips_an_entry_it_cannot_read_and_still_succeeds() {
    let dir = tempfile::tempdir().unwrap();
    let list = json!([{"path": 7}, legacy("ok.mp4", Some(BG), None)]);
    ledger::import_recent_exports(dir.path(), &list).unwrap();
    assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["ok.mp4"]);
}

#[test]
fn the_import_fails_on_a_broken_or_newer_log_but_imports_the_rest_and_never_overwrites_it() {
    for content in ["{ not json", r#"{"version": 3, "clips": []}"#] {
        let dir = tempfile::tempdir().unwrap();
        let path = write_log(dir.path(), BG, content);
        let list = json!([legacy("a.mp4", Some(BG), None), legacy("b.mp4", Some(CLIP), None)]);
        let err = ledger::import_recent_exports(dir.path(), &list).err().unwrap();
        assert!(matches!(err, AppError::Parse(_)), "{err:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
        assert_eq!(paths(&ledger::recent(dir.path()).unwrap()), ["b.mp4"]);
    }
}

#[test]
fn the_import_of_something_that_is_not_a_list_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    ledger::import_recent_exports(dir.path(), &json!("nonsense")).unwrap();
    assert!(!dir.path().join("exports").exists());
}
