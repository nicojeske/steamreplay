//! The CLI on a PC with Nightcap: its Recordings through the pointer file.

mod common;

use std::fs;

use common::TestEnv;
use serde_json::json;
use steamreplay_core::media::ffmpeg;
use steamreplay_testkit::nightcap::{self, Spec};

#[test]
fn lists_nightcaps_recordings_without_the_highlights_of_the_stopgap() {
    let ffmpeg = match ffmpeg::locate(None) {
        Ok(paths) => paths.ffmpeg,
        Err(e) => return eprintln!("ffmpeg not found, skipping ({e})"),
    };
    let mut t = TestEnv::new();
    let root = t.scratch().join("nightcap");
    let r = nightcap::make(&ffmpeg, &root, Spec { game: "My Shortcut".into(), ..Default::default() });
    let pointer = t.scratch().join("pointer");
    fs::write(&pointer, format!("{}\n", root.display())).unwrap();
    t.env.nightcap_pointer = Some(pointer);

    // While the override pointed at Nightcap's root, its Recordings were `custom/…`.
    let suggestion = json!([{
        "startS": 1.0, "endS": 5.0, "kind": "funny", "title": "Old", "reason": "Made under the stopgap", "rank": 3
    }]);
    let old = format!("custom/bg/{}", r.folder);
    t.set_setting("recordingsRootOverride", json!(root));
    let made = ["highlights", "suggest", "--recording", &old, "--model", "test"];
    t.run_with_stdin(&made, &suggestion.to_string()).ok();
    let file = t.env.data_dir.join("highlights").join(format!("custom__bg__{}.highlights.json", r.folder));
    let before = fs::read(&file).unwrap();

    t.set_setting("recordingsRootOverride", json!(""));
    let id = format!("nightcap/bg/{}", r.folder);
    let listed = t.run(&["recordings"]).ok();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!((&listed[0]["id"], &listed[0]["game"]), (&json!(id), &json!("My Shortcut")));
    assert_eq!(listed[0]["counts"], json!({"suggested": 0, "kept": 0, "ignored": 0}));
    assert_eq!(t.run(&["highlights", "list", "--recording", &id]).ok()["records"], json!([]));
    assert_eq!(fs::read(&file).unwrap(), before, "the old ones stay where they are");

    let info = t.run(&["info"]).ok();
    assert_eq!(info["nightcapRoot"], json!(root));
    assert_eq!(info["recordingsRoots"].as_array().unwrap().len(), 1);
}

#[test]
fn lists_a_recording_of_another_format_with_only_video_and_the_mix() {
    let ffmpeg = match ffmpeg::locate(None) {
        Ok(paths) => paths.ffmpeg,
        Err(e) => return eprintln!("ffmpeg not found, skipping ({e})"),
    };
    let mut t = TestEnv::new();
    let root = t.scratch().join("nightcap");
    let r = nightcap::make(&ffmpeg, &root, Spec { format: Some(2), game: "Newer Game".into(), ..Default::default() });
    for stream in 2..6 {
        fs::remove_file(r.chunk(stream, 1)).unwrap();
        fs::remove_file(r.dir.join(format!("init-stream{stream}.m4s"))).unwrap();
    }
    let pointer = t.scratch().join("pointer");
    fs::write(&pointer, format!("{}\n", root.display())).unwrap();
    t.env.nightcap_pointer = Some(pointer);

    let listed = t.run(&["recordings"]).ok();
    assert_eq!(
        (&listed[0]["game"], listed[0]["durationS"].as_f64()),
        (&json!("Newer Game"), Some(3.0 * r.chunks().len() as f64))
    );
}
