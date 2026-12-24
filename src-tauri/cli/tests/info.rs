mod common;

use common::TestEnv;

fn path_str(p: &std::path::Path) -> String {
    p.to_string_lossy().into_owned()
}

#[test]
fn info_reports_the_data_and_cache_folders_and_the_settings_file() {
    let t = TestEnv::new();
    let info = t.run(&["info"]).ok();
    assert_eq!(info["dataDir"], path_str(&t.env.data_dir));
    assert_eq!(info["cacheDir"], path_str(&t.env.cache_root));
    assert_eq!(info["settingsFile"], path_str(&t.settings_file()));
}

#[test]
fn info_reports_the_recordings_root_from_the_settings_override() {
    let t = TestEnv::with_recordings();
    let info = t.run(&["info"]).ok();
    assert_eq!(info["steamRoots"], serde_json::json!([]));
    let roots = info["recordingsRoots"].as_array().unwrap();
    assert_eq!(roots.len(), 1, "{info}");
    let found = std::path::PathBuf::from(roots[0].as_str().unwrap());
    assert_eq!(found.canonicalize().unwrap(), t.recordings_root().canonicalize().unwrap());
}

#[test]
fn info_reports_ffmpeg_and_the_laughter_model_as_a_path_or_an_error() {
    let info = TestEnv::new().run(&["info"]).ok();
    // Whether this machine has them is unknown: each is either found or an {error}.
    let ffmpeg = &info["ffmpeg"];
    if ffmpeg.get("error").is_some() {
        assert!(ffmpeg["error"].is_string(), "{ffmpeg}");
    } else {
        assert!(ffmpeg["path"].is_string() && ffmpeg["version"].is_string(), "{ffmpeg}");
        assert!(["settings", "bundled", "path"].contains(&ffmpeg["source"].as_str().unwrap()), "{ffmpeg}");
    }
    let model = &info["laughterModel"];
    if let Some(path) = model.as_str() {
        assert!(path.ends_with("mn10_as.onnx"), "{model}");
    } else {
        assert!(model["error"].is_string(), "{model}");
    }
}

#[test]
fn info_reports_an_ffmpeg_folder_from_the_settings_that_has_no_ffmpeg_as_tried() {
    let t = TestEnv::new();
    let empty = t.scratch().join("no-ffmpeg-here");
    std::fs::create_dir_all(&empty).unwrap();
    t.set_setting("ffmpegDir", serde_json::Value::String(path_str(&empty)));
    let ffmpeg = &t.run(&["info"]).ok()["ffmpeg"];
    // It falls back to the next places, so it may still be found, but never in the settings folder.
    match ffmpeg["error"].as_str() {
        Some(e) => assert!(e.contains("no-ffmpeg-here"), "{e}"),
        None => assert!(["bundled", "path"].contains(&ffmpeg["source"].as_str().unwrap()), "{ffmpeg}"),
    }
}

#[test]
fn info_fails_with_a_parse_error_on_a_broken_settings_file() {
    let t = TestEnv::new();
    std::fs::create_dir_all(&t.env.data_dir).unwrap();
    std::fs::write(t.settings_file(), "{ not json").unwrap();
    let e = t.run(&["info"]).err(1);
    assert_eq!(e["kind"], "parse");
    assert_eq!(e["message"], "The settings file is damaged");
    assert!(e["details"].as_str().unwrap().contains("settings.json"), "{e}");
}

#[test]
fn info_without_settings_or_steam_finds_no_recordings_roots() {
    let info = TestEnv::new().run(&["info"]).ok();
    assert_eq!(info["recordingsRoots"], serde_json::json!([]));
}

#[test]
fn info_reports_the_asr_and_vad_models_as_a_path_or_an_error_and_the_onnxruntime_version() {
    let info = TestEnv::new().run(&["info"]).ok();
    // Whether `pnpm fetch-asr-model` ran on this machine is unknown: each is a path or an {error}.
    for key in ["asrModel", "vadModel"] {
        let v = &info[key];
        if let Some(path) = v.as_str() {
            assert!(std::path::Path::new(path).exists(), "{key}: {v}");
        } else {
            let msg = v["error"].as_str().unwrap_or_else(|| panic!("{key}: {v}"));
            assert!(msg.contains("pnpm fetch-asr-model"), "{key}: {msg}");
        }
    }
    // The version the CLI was built with, e.g. "1.31.0"; the CLI always has the feature on.
    let ort = info["onnxruntime"].as_str().unwrap_or_else(|| panic!("{}", info["onnxruntime"]));
    assert!(ort.chars().next().is_some_and(|c| c.is_ascii_digit()), "{ort}");
}

/// The skill compares `builtFrom` with the same `git log` to tell a stale install from a fresh one.
#[test]
fn info_reports_the_last_commit_that_changed_the_cli_sources() {
    let t = TestEnv::new();
    let info = t.run(&["info"]).ok();
    let out = std::process::Command::new("git")
        .args([
            "log",
            "-1",
            "--format=%H",
            "--",
            "src-tauri/cli",
            "src-tauri/core",
            "src-tauri/Cargo.toml",
            "src-tauri/Cargo.lock",
        ])
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .output()
        .expect("git runs");
    let expected = String::from_utf8(out.stdout).unwrap().trim().to_owned();
    assert_eq!(expected.len(), 40, "git log printed {expected:?}");
    assert_eq!(info["builtFrom"], expected);
}

#[test]
fn info_reports_fireshare_as_connected_with_a_url_and_a_token_and_never_prints_the_token() {
    let t = TestEnv::new();
    t.set_setting("fireshareUrl", serde_json::json!("https://clips.example.com"));
    t.set_setting("fireshareToken", serde_json::json!("fsk_secret_token"));
    let ran = t.run(&["info"]);
    assert!(!ran.stdout.contains("fsk_secret_token"), "{}", ran.stdout);
    let info = ran.ok();
    assert_eq!(info["fireshare"], serde_json::json!({"url": "https://clips.example.com", "connected": true}));
}

#[test]
fn info_reports_fireshare_as_not_connected_without_a_token_or_a_url() {
    let t = TestEnv::new();
    assert_eq!(t.run(&["info"]).ok()["fireshare"], serde_json::json!({"url": null, "connected": false}));
    t.set_setting("fireshareUrl", serde_json::json!("https://clips.example.com"));
    t.set_setting("fireshareToken", serde_json::json!(""));
    assert_eq!(
        t.run(&["info"]).ok()["fireshare"],
        serde_json::json!({"url": "https://clips.example.com", "connected": false})
    );
}
