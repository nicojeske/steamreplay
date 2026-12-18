//! Every clip SteamReplay uploaded, across recordings, through `uploads::list`.

use std::path::{Path, PathBuf};

use steamreplay_core::exports::{self, ExportModeKind, ExportedClip};
use steamreplay_core::highlights::{self, ClipRequest, Status, Suggestion, TitledRange};
use steamreplay_core::uploads::{self, UploadKind, UploadedClip};

const BG: &str = "115461900/bg/bg_1445790_20261015_210120";
const CLIP: &str = "115461900/clip/clip_1623730_20261010_164846";
const AT: &str = "2026-10-16T10:00:00+02:00";
const URL: &str = "https://fireshare.example/w/";

fn suggestion(start_s: f64) -> Suggestion {
    let value = serde_json::json!({
        "startS": start_s, "endS": start_s + 20.0, "kind": "funny", "title": format!("Titel {start_s}"),
        "reason": "Grund", "rank": 3
    });
    Suggestion::from_json(&value, 3600.0).unwrap()
}

/// Writes a file where the clip request says, as the real exporter does.
fn exporter(req: &ClipRequest) -> Result<(), steamreplay_core::error::AppError> {
    std::fs::write(req.out, b"mp4").unwrap();
    Ok(())
}

fn exported(file: &Path, name: Option<&str>, in_s: f64, link: Option<&str>) -> ExportedClip {
    ExportedClip {
        path: file.to_path_buf(),
        name: name.map(str::to_owned),
        in_s,
        out_s: in_s + 10.0,
        mode: ExportModeKind::Fast,
        size_bytes: 3,
        finished_at: AT.to_owned(),
        fireshare_url: link.map(|l| format!("{URL}{l}")),
    }
}

#[test]
fn an_empty_data_dir_has_no_uploads() {
    let dir = tempfile::tempdir().unwrap();
    assert!(uploads::list(dir.path()).unwrap().is_empty());
}

#[test]
fn lists_linked_highlights_and_exports_of_every_recording_with_file_existence() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();

    // BG: a kept highlight with a link and its clip, one without a link, an ignored one that still has a link.
    let batch = [suggestion(100.0), suggestion(200.0), suggestion(300.0), suggestion(400.0)];
    let added = highlights::add_suggestions(data, BG, "opus", AT, &batch, true).unwrap().added;
    let range = |s: f64, t: &str| TitledRange { start_s: s, end_s: s + 20.0, title: t.to_owned() };
    let kept_linked =
        highlights::approve(data, BG, &added[0].id, Status::Suggested, &range(100.0, "Kept"), &[], exporter).unwrap();
    highlights::record_upload(data, BG, &added[0].id, &format!("{URL}hl1")).unwrap();
    highlights::approve(
        data,
        BG,
        &added[1].id,
        Status::Suggested,
        &range(200.0, "Kept, never uploaded"),
        &[],
        exporter,
    )
    .unwrap();
    // Un-approved after the upload: no clip any more, but the link remains.
    highlights::approve(data, BG, &added[2].id, Status::Suggested, &range(300.0, "Un-approved"), &[], exporter)
        .unwrap();
    highlights::record_upload(data, BG, &added[2].id, &format!("{URL}hl3")).unwrap();
    highlights::unapprove(data, BG, &added[2].id).unwrap();
    // added[3] stays a pending suggestion: it has no link.

    // CLIP: another highlight whose clip file was deleted by hand.
    let other = highlights::add_suggestions(data, CLIP, "opus", AT, &[suggestion(50.0)], true).unwrap().added;
    let gone =
        highlights::approve(data, CLIP, &other[0].id, Status::Suggested, &range(50.0, "Gone"), &[], exporter).unwrap();
    highlights::record_upload(data, CLIP, &other[0].id, &format!("{URL}hl4")).unwrap();
    std::fs::remove_file(gone.clip.as_ref().unwrap()).unwrap();

    // Exports: one with a name and a file, one linked whose file is gone and has no name, one without link.
    let present = data.join("Export A.mp4");
    std::fs::write(&present, b"mp4").unwrap();
    exports::record(data, BG, &exported(&present, Some("Ace"), 10.0, Some("ex1"))).unwrap();
    exports::record(data, BG, &exported(&data.join("missing_clip.mp4"), None, 20.0, Some("ex2"))).unwrap();
    exports::record(data, BG, &exported(&present, Some("Not shared"), 30.0, None)).unwrap();

    let listed = uploads::list(data).unwrap();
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
    exports::record(data, BG, &exported(&file, None, 1.0, Some("ok"))).unwrap();
    let broken = highlights::path(data, CLIP);
    std::fs::create_dir_all(broken.parent().unwrap()).unwrap();
    std::fs::write(&broken, "{ not json").unwrap();

    let listed = uploads::list(data).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].url, format!("{URL}ok"));
    assert_eq!(std::fs::read_to_string(&broken).unwrap(), "{ not json");
}
