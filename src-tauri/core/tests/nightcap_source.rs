//! Nightcap's root as one more source of recordings beside Steam's accounts.

mod common;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use steamreplay_core::steam::diagnostics;
use steamreplay_core::steam::locate::{self, Discovery};
use steamreplay_core::steam::nightcap::TracksNote;
use steamreplay_core::steam::recordings::{SessionDetail, get_session, list_sessions};
use steamreplay_core::steam::zone::Zone;
use steamreplay_testkit::nightcap::{self, MarkerSpec, Spec};

/// Times as they are in the names.
const UTC: Zone = |utc| utc;
const STEAM_ID: &str = "111/bg/bg_70_20261220_200000";

/// A Steam folder with one recording, Nightcap's root and its pointer file.
struct Machine {
    dir: tempfile::TempDir,
    ffmpeg: PathBuf,
}

impl Machine {
    /// `None` (with a note) without ffmpeg.
    fn new() -> Option<Self> {
        let ffmpeg = common::ffmpeg_or_skip()?.ffmpeg;
        let m = Self { dir: tempfile::tempdir().unwrap(), ffmpeg };
        let video = m.steam().join("userdata/111/gamerecordings/video/bg_70_20261220_200000");
        fs::create_dir_all(&video).unwrap();
        fs::write(video.join("chunk-stream0-00001.m4s"), b"v").unwrap();
        fs::write(m.pointer(), format!("{}\n", m.root().display())).unwrap();
        Some(m)
    }

    fn steam(&self) -> PathBuf {
        self.dir.path().join("Steam")
    }

    fn root(&self) -> PathBuf {
        self.dir.path().join("night cap")
    }

    fn pointer(&self) -> PathBuf {
        self.dir.path().join("pointer")
    }

    fn make(&self, spec: Spec) -> nightcap::Recording {
        nightcap::make(&self.ffmpeg, &self.root(), Spec { chunks: 1, ..spec })
    }

    fn discover(&self, override_root: Option<&Path>) -> Discovery {
        locate::discover(&[self.steam()], Some(&self.pointer()), override_root)
    }

    fn detail(&self, id: &str) -> SessionDetail {
        get_session(&self.discover(None).accounts, &HashMap::new(), id, UTC).unwrap()
    }
}

fn ids(found: &Discovery) -> Vec<String> {
    list_sessions(&found.accounts, &HashMap::new(), UTC).into_iter().map(|s| s.id).collect()
}

#[test]
fn listed_beside_steams_with_the_name_nightcap_knows() {
    let Some(m) = Machine::new() else { return };
    let r = m.make(Spec { appid: 3_000_000_001, game: "My Shortcut".into(), ..Default::default() });
    let id = format!("nightcap/bg/{}", r.folder);
    assert_eq!(ids(&m.discover(None)), [id.as_str(), STEAM_ID]);

    let d = m.detail(&id);
    assert_eq!((d.summary.account_id.as_str(), d.summary.game_name.as_str()), ("nightcap", "My Shortcut"));
    assert!(d.separate_tracks);
    let steam = m.detail(STEAM_ID);
    assert_eq!(steam.summary.game_name, "App 70");
    assert!(!steam.separate_tracks);
    // Its export folder is SteamReplay's own setting, then the video folder: Steam's is per account.
    assert!(m.discover(None).accounts.iter().find(|a| a.is_nightcap()).unwrap().export_dir.is_none());

    fs::remove_file(m.pointer()).unwrap();
    assert_eq!(ids(&m.discover(None)), [STEAM_ID], "without a pointer file nothing changes");
    assert!(m.discover(None).nightcap.is_none());
}

#[test]
fn the_tracks_need_a_format_we_know() {
    let Some(m) = Machine::new() else { return };
    let names = HashMap::from([(5, "Steam's Name".to_owned()), (6, "Steam's Name".to_owned())]);
    let detail = |spec: Spec| {
        let r = m.make(spec);
        get_session(&m.discover(None).accounts, &names, &format!("nightcap/bg/{}", r.folder), UTC).unwrap()
    };
    let newer = detail(Spec { appid: 5, format: Some(2), ..Default::default() });
    assert_eq!((newer.separate_tracks, newer.summary.game_name.as_str()), (false, "Nightcap Fake Game"));
    let without = detail(Spec { appid: 6, format: None, ..Default::default() });
    assert_eq!((without.separate_tracks, without.summary.game_name.as_str()), (false, "Steam's Name"));
    assert_eq!((newer.tracks_note, without.tracks_note), (Some(TracksNote::OtherFormat), Some(TracksNote::NoInfo)));
    assert_eq!(m.detail(STEAM_ID).tracks_note, None, "Steam's have no note");
}

#[test]
fn markers_come_from_the_recordings_own_timeline_file() {
    let Some(m) = Machine::new() else { return };
    let markers = vec![
        MarkerSpec { time_ms: 1500, achievement: None },
        MarkerSpec { time_ms: 2000, achievement: Some("First Win".into()) },
    ];
    let first = m.make(Spec { markers, ..Default::default() });
    let later = "2026-12-27T19:30:09Z".parse().unwrap();
    let second = m.make(Spec { start: later, ..Default::default() });

    let d = m.detail(&format!("nightcap/bg/{}", first.folder));
    let found: Vec<_> = d.markers.iter().map(|m| (m.kind.as_str(), m.video_time_s, m.title.as_str())).collect();
    assert_eq!(found, [("usermarker", 1.5, ""), ("achievement", 2.0, "First Win")]);
    // Compared as the app writes it: Windows' temp folder can have a short name (`RUNNER~1`).
    let timeline = dunce::canonicalize(first.timeline()).unwrap();
    assert_eq!(d.timeline_file, Some(timeline));

    // No file means no Markers, not those of the Recording before it.
    let d = m.detail(&format!("nightcap/bg/{}", second.folder));
    assert_eq!((d.markers.len(), d.markers_outside, d.timeline_file), (0, 0, None));
}

#[test]
fn the_folder_override_replaces_it_too() {
    let Some(m) = Machine::new() else { return };
    let r = m.make(Spec::default());
    let steam = m.steam().join("userdata/111/gamerecordings");
    assert_eq!(ids(&m.discover(Some(&steam))), [STEAM_ID]);
    // The stopgap from before: Nightcap's root as the override stays `custom`, one sound, Steam's names.
    let found = m.discover(Some(&m.root()));
    let id = format!("custom/bg/{}", r.folder);
    assert_eq!(ids(&found), [id.as_str()]);
    let d = get_session(&found.accounts, &HashMap::new(), &id, UTC).unwrap();
    assert_eq!((d.separate_tracks, d.summary.game_name.as_str()), (false, "App 4000001"));
}

#[test]
fn the_diagnostics_say_where_nightcaps_footage_is() {
    let Some(m) = Machine::new() else { return };
    let r = m.make(Spec::default());
    let report =
        |found: &Discovery| diagnostics::report(found, None, &list_sessions(&found.accounts, &HashMap::new(), UTC));
    let text = report(&m.discover(None));
    let root = m.root().display().to_string();
    assert!(text.contains(&format!("Nightcap's root:\n  [x] {root}")), "{text}");
    assert!(text.contains(&format!("\n  nightcap: {}", dunce::canonicalize(m.root()).unwrap().display())), "{text}");
    assert!(text.contains(&format!("\n  nightcap/bg/{} | Nightcap Fake Game |", r.folder)), "{text}");

    // Its disk is unplugged.
    fs::rename(m.root(), m.dir.path().join("away")).unwrap();
    let found = m.discover(None);
    assert_eq!(ids(&found), [STEAM_ID]);
    assert!(report(&found).contains(&format!("Nightcap's root:\n  [ ] {root}\n")));

    fs::remove_file(m.pointer()).unwrap();
    assert!(report(&m.discover(None)).contains("Nightcap's root:\n  no pointer file\n"));
}
