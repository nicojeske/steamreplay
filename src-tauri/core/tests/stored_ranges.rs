//! Highlights, suggestions and exported Clips stay on their footage when a Recording's oldest chunks are
//! trimmed, and files of an older version are converted once. The Recordings are folders shaped as Steam
//! writes them, trimmed by deleting chunks.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use steamreplay_core::error::AppError;
use steamreplay_core::highlights::{self, HighlightRecord, Segment, Suggestion};
use steamreplay_core::ledger::{self, ExportModeKind, ExportedClip};
use steamreplay_core::steam::locate::SteamAccount;
use steamreplay_core::steam::recordings::{SessionDetail, get_session};
use steamreplay_core::stored_ranges;

const FOLDER: &str = "bg_1623730_20261010_164846";
const ID: &str = "1/bg/bg_1623730_20261010_164846";
const AT: &str = "2026-10-16T10:00:00+02:00";
/// The offset of the Recording of [`Fixture::new`]: chunk 3418 of 3 s each is its first one left.
const OFFSET_S: f64 = 10_251.0;

/// A data folder and a pruned Steam Recording with chunks 3418 to 3517, 300 s.
struct Fixture {
    dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let f = Self { dir: tempfile::tempdir().unwrap() };
        fs::create_dir_all(f.footage()).unwrap();
        for n in 3418..=3517 {
            for stream in 0..2 {
                fs::write(f.chunk(stream, n), b"x").unwrap();
            }
        }
        let mpd = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/session_1623730_pruned.mpd");
        fs::copy(mpd, f.mpd()).unwrap();
        // One just written would mean that the Recording is still being written.
        let manifest = fs::File::options().write(true).open(f.mpd()).unwrap();
        manifest.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
        fs::create_dir_all(f.data().join("highlights")).unwrap();
        fs::create_dir_all(f.data().join("exports")).unwrap();
        f
    }

    fn data(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    fn root(&self) -> PathBuf {
        self.dir.path().join("gamerecordings")
    }

    fn footage(&self) -> PathBuf {
        self.root().join("video").join(FOLDER)
    }

    fn mpd(&self) -> PathBuf {
        self.footage().join("session.mpd")
    }

    fn chunk(&self, stream: u8, n: u32) -> PathBuf {
        self.footage().join(format!("chunk-stream{stream}-{n:05}.m4s"))
    }

    /// Deletes the oldest `count` chunks, as Steam does to make room: the manifest stays as it is.
    fn trim(&self, count: u32) {
        let first = self.detail().chunks.first;
        for n in first..first + count {
            for stream in 0..2 {
                fs::remove_file(self.chunk(stream, n)).unwrap();
            }
        }
    }

    fn detail(&self) -> SessionDetail {
        let account = SteamAccount { account_id: "1".into(), recordings_root: self.root(), export_dir: None };
        get_session(&[account], &HashMap::new(), ID, |utc| utc).unwrap()
    }

    /// What the app and the CLI do when they find the Recording on disk; its offset now.
    fn seen(&self) -> f64 {
        let summary = self.detail().summary;
        stored_ranges::migrate(&self.data(), &summary);
        summary.offset_s
    }

    fn highlights_file(&self) -> PathBuf {
        highlights::path(&self.data(), ID)
    }

    fn records(&self, offset_s: f64) -> Vec<HighlightRecord> {
        highlights::list(&self.data(), ID, offset_s).unwrap().records
    }

    /// The ranges of the records shown now, in the file's order.
    fn shown(&self) -> Vec<Vec<(f64, f64)>> {
        let offset_s = self.seen();
        self.records(offset_s).iter().map(|r| ranges(&r.segments)).collect()
    }

    fn suggest(&self, offset_s: f64, start_s: f64) -> HighlightRecord {
        let batch = [suggestion(start_s)];
        let done = highlights::add_suggestions(&self.data(), ID, offset_s, "opus", AT, &batch, false).unwrap();
        done.added.into_iter().next().unwrap()
    }
}

fn ranges(segments: &[Segment]) -> Vec<(f64, f64)> {
    segments.iter().map(|s| (s.start_s, s.end_s)).collect()
}

fn suggestion(start_s: f64) -> Suggestion {
    let value =
        json!({"startS": start_s, "endS": start_s + 20.5, "kind": "fail", "title": "T", "reason": "R", "rank": 4});
    Suggestion::from_json(&value, 3600.0).unwrap()
}

fn clip(in_s: f64) -> ExportedClip {
    ExportedClip {
        path: PathBuf::from("clip.mp4"),
        name: None,
        game_name: "Game".to_owned(),
        in_s,
        out_s: in_s + 12.5,
        segments: vec![Segment { start_s: in_s, end_s: in_s + 12.5 }],
        mode: ExportModeKind::Precise,
        preset: None,
        opts: None,
        has_tracks: false,
        tracks_unreadable: false,
        size_bytes: 1,
        finished_at: "2026-12-12T20:15:00+01:00".to_owned(),
        fireshare_url: None,
        upload_title: None,
        removed_from_recent: false,
    }
}

/// A highlights file of version 2, whose times are video time, with fields this build doesn't know.
const OLD_HIGHLIGHTS: &str = r#"{"version": 2, "future": {"a": [1, 2.50]}, "records": [
    {"id": "h1", "recording": "1/bg/bg_1623730_20261010_164846", "segments": [{"startS": 30.25, "endS": 40.1, "note": "x"}, {"startS": 50, "endS": 60}],
     "kind": "funny", "title": "Ä \"quoted\"", "reason": "G", "rank": 3, "status": "suggested", "model": "opus", "createdAt": "2026-10-16T10:00:00+02:00", "later": 1.50}
], "runs": [{"finishedAt": "2026-10-16T10:00:00+02:00", "model": "opus", "suggestions": 1}]}"#;

const OLD_EXPORTS: &str = r#"{"version": 1, "clips": [
    {"path": "clip.mp4", "name": "A", "gameName": "Game", "inS": 30.25, "outS": 60.0, "segments": [{"startS": 30.25, "endS": 40.1}, {"startS": 50.0, "endS": 60.0}],
     "mode": "precise", "sizeBytes": 5, "finishedAt": "2026-12-12T20:15:00+01:00"}
]}"#;

// ---- Trimming ----

#[test]
fn records_and_clips_stay_on_their_footage_when_the_recording_is_trimmed() {
    let f = Fixture::new();
    let offset_s = f.seen();
    assert_eq!(offset_s, OFFSET_S);
    f.suggest(offset_s, 100.25);
    ledger::record(&f.data(), ID, offset_s, &clip(200.0)).unwrap();

    f.trim(10);

    assert_eq!(f.shown(), [[(70.25, 90.75)]], "30 s of footage are gone before it");
    let clips = ledger::clips_of(&f.data(), ID, f.seen()).unwrap();
    assert_eq!((clips[0].in_s, clips[0].out_s, ranges(&clips[0].segments)), (170.0, 182.5, vec![(170.0, 182.5)]));
}

#[test]
fn what_is_loaded_before_a_trim_and_saved_after_it_lands_on_the_footage_it_was_meant_for() {
    let f = Fixture::new();
    let shown_at = f.seen();
    let record = f.suggest(shown_at, 100.25);

    f.trim(10);
    f.seen();

    // The app still shows the Recording as it was: its times are those of `shown_at`.
    let ignored = highlights::ignore(&f.data(), ID, shown_at, &record.id).unwrap();
    assert_eq!(ranges(&ignored.segments), [(100.25, 120.75)], "answered in the caller's times");
    f.suggest(shown_at, 200.0);
    ledger::record(&f.data(), ID, shown_at, &clip(200.0)).unwrap();

    assert_eq!(f.shown(), [[(70.25, 90.75)], [(170.0, 190.5)]]);
    assert_eq!(ledger::clips_of(&f.data(), ID, f.seen()).unwrap()[0].in_s, 170.0);
}

#[test]
fn a_range_wholly_in_trimmed_footage_keeps_its_record_and_moves_onto_no_other_footage() {
    let f = Fixture::new();
    let offset_s = f.seen();
    let record = f.suggest(offset_s, 3.0);
    ledger::record(&f.data(), ID, offset_s, &clip(3.0)).unwrap();

    f.trim(20);

    assert_eq!(f.shown(), [[(-57.0, -36.5)]], "before the first footage there is");
    let now = f.seen();
    assert_eq!(ledger::clips_of(&f.data(), ID, now).unwrap()[0].in_s, -57.0);
    // It can still be decided on, and what is new at the start of the footage doesn't collide with it.
    highlights::ignore(&f.data(), ID, now, &record.id).unwrap();
    let batch = [suggestion(0.0)];
    let added = highlights::add_suggestions(&f.data(), ID, now, "opus", AT, &batch, false).unwrap();
    assert_eq!((added.added.len(), added.dropped.len()), (1, 0));
    assert_eq!(f.records(now).len(), 2);
}

// ---- Files of an older version ----

#[test]
fn an_older_file_is_converted_once_and_shows_the_same_footage_as_before() {
    let f = Fixture::new();
    fs::write(f.highlights_file(), OLD_HIGHLIGHTS).unwrap();
    fs::write(ledger::log_path(&f.data(), ID), OLD_EXPORTS).unwrap();
    let files = || [f.highlights_file(), ledger::log_path(&f.data(), ID)].map(|p| fs::read_to_string(p).unwrap());

    let shown = f.shown();

    assert_eq!(shown, [[(30.25, 40.1), (50.0, 60.0)]]);
    let clips = ledger::clips_of(&f.data(), ID, OFFSET_S).unwrap();
    assert_eq!((clips[0].in_s, clips[0].out_s, ranges(&clips[0].segments)), (30.25, 60.0, shown[0].clone()));

    // Again, also after a trim: nothing is converted a second time.
    let converted = files();
    f.seen();
    f.trim(5);
    assert_eq!(f.shown(), [[(15.25, 25.1), (35.0, 45.0)]]);
    assert_eq!(files(), converted);

    let [records, clips] = converted.map(|text| serde_json::from_str::<Value>(&text).unwrap());
    assert_eq!((&records["version"], &clips["version"]), (&json!(3), &json!(2)));
    let first = json!({"startS": OFFSET_S + 30.25, "endS": OFFSET_S + 40.1, "note": "x"});
    assert_eq!(records["records"][0]["segments"][0], first, "from the Recording's start, unknown fields kept");
    assert_eq!(clips["clips"][0]["inS"], OFFSET_S + 30.25);
}

#[test]
fn converting_keeps_everything_but_the_times() {
    let f = Fixture::new();
    fs::write(f.highlights_file(), OLD_HIGHLIGHTS).unwrap();
    f.seen();
    let text = fs::read_to_string(f.highlights_file()).unwrap();
    for kept in [r#"{"a": [1, 2.50]}"#, r#""later":1.50"#, r#"Ä \"quoted\""#] {
        assert!(text.replace("\": ", "\":").contains(&kept.replace("\": ", "\":")), "{kept} in {text}");
    }
    let (before, mut after): (Value, Value) =
        (serde_json::from_str(OLD_HIGHLIGHTS).unwrap(), serde_json::from_str(&text).unwrap());
    after["version"] = before["version"].clone();
    after["records"][0]["segments"] = before["records"][0]["segments"].clone();
    assert_eq!(after, before);
}

#[test]
fn a_version_1_file_is_converted_too() {
    let f = Fixture::new();
    let old = r#"{"version": 1, "records": [{"id": "h1", "recording": "r", "startS": 30.0, "endS": 40.0, "kind": "funny",
        "title": "T", "reason": "G", "rank": 3, "status": "kept", "model": "opus", "createdAt": "2026-10-16T10:00:00+02:00"}], "runs": []}"#;
    fs::write(f.highlights_file(), old).unwrap();
    assert_eq!(f.shown(), [[(30.0, 40.0)]]);
    f.trim(2);
    assert_eq!(f.shown(), [[(24.0, 34.0)]]);
}

#[test]
fn the_files_of_a_recording_that_is_not_there_stay_as_they_are_and_readable() {
    let f = Fixture::new();
    fs::write(f.highlights_file(), OLD_HIGHLIGHTS).unwrap();
    let gone = "1/bg/bg_1_20200101_000000";
    let other = highlights::path(&f.data(), gone);
    fs::write(&other, OLD_HIGHLIGHTS).unwrap();
    let other_log = ledger::log_path(&f.data(), gone);
    fs::write(&other_log, OLD_EXPORTS).unwrap();

    f.seen();

    assert_eq!(fs::read_to_string(&other).unwrap(), OLD_HIGHLIGHTS);
    assert_eq!(fs::read_to_string(&other_log).unwrap(), OLD_EXPORTS);
    let listed = highlights::list(&f.data(), gone, 0.0).unwrap();
    assert_eq!(ranges(&listed.records[0].segments), [(30.25, 40.1), (50.0, 60.0)]);
    assert_eq!(ledger::clips_of(&f.data(), gone, 0.0).unwrap()[0].in_s, 30.25);
    assert!(ledger::recent(&f.data()).unwrap().iter().any(|e| e.recording == gone));
}

#[test]
fn a_file_waits_while_the_recordings_offset_is_not_certain() {
    let f = Fixture::new();
    fs::write(f.highlights_file(), OLD_HIGHLIGHTS).unwrap();
    let mpd = fs::read(f.mpd()).unwrap();
    // Half written: where its chunks are can't be told.
    fs::write(f.mpd(), &mpd[..200]).unwrap();
    let offset_s = f.seen();
    assert_eq!(fs::read_to_string(f.highlights_file()).unwrap(), OLD_HIGHLIGHTS);

    // Until then its times are read and written as video time, as ever.
    assert_eq!(ranges(&f.records(offset_s)[0].segments), [(30.25, 40.1), (50.0, 60.0)]);
    f.suggest(offset_s, 100.0);
    let text = fs::read_to_string(f.highlights_file()).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["version"], 2);

    fs::write(f.mpd(), &mpd).unwrap();
    assert_eq!(f.shown(), [vec![(30.25, 40.1), (50.0, 60.0)], vec![(100.0, 120.5)]]);
    f.trim(1);
    assert_eq!(f.shown(), [vec![(27.25, 37.1), (47.0, 57.0)], vec![(97.0, 117.5)]]);
}

#[test]
fn a_broken_or_newer_file_is_left_alone_and_refused() {
    for content in [
        "{ not json",
        r#"{"version": 2, "records": [{"id": "h1"}], "runs": []}"#,
        r#"{"version": 4, "records": [], "runs": []}"#,
    ] {
        let f = Fixture::new();
        fs::write(f.highlights_file(), content).unwrap();
        let offset_s = f.seen();
        assert_eq!(fs::read_to_string(f.highlights_file()).unwrap(), content);
        assert!(matches!(highlights::list(&f.data(), ID, offset_s), Err(AppError::Parse(_))), "{content}");
    }
    let f = Fixture::new();
    let newer = r#"{"version": 3, "clips": []}"#;
    fs::write(ledger::log_path(&f.data(), ID), newer).unwrap();
    let offset_s = f.seen();
    assert!(matches!(ledger::clips_of(&f.data(), ID, offset_s), Err(AppError::Parse(_))));
    assert_eq!(fs::read_to_string(ledger::log_path(&f.data(), ID)).unwrap(), newer);
}

#[test]
fn converting_while_others_write_loses_nothing_and_converts_once() {
    let f = Fixture::new();
    fs::write(f.highlights_file(), OLD_HIGHLIGHTS).unwrap();
    let summary = f.detail().summary;
    std::thread::scope(|scope| {
        for i in 0..8 {
            let (data, summary) = (f.data(), &summary);
            scope.spawn(move || {
                stored_ranges::migrate(&data, summary);
                let batch = [suggestion(70.0 + 25.0 * f64::from(i))];
                highlights::add_suggestions(&data, ID, summary.offset_s, "opus", AT, &batch, false).unwrap();
            });
        }
    });
    let mut shown = f.shown();
    shown.sort_by(|a, b| a[0].0.total_cmp(&b[0].0));
    assert_eq!(shown.len(), 9);
    assert_eq!(shown[0], [(30.25, 40.1), (50.0, 60.0)]);
    for (i, record) in shown[1..].iter().enumerate() {
        let start_s = 70.0 + 25.0 * i as f64;
        assert_eq!(record[..], [(start_s, start_s + 20.5)]);
    }
    let left: Vec<_> = fs::read_dir(f.data().join("highlights")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left.len(), 1, "no .tmp file is left: {left:?}");
}
