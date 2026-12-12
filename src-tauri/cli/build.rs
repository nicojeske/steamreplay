//! Stamps the binary with the last commit that changed the CLI's sources, reported by `info` as
//! `builtFrom`. The gather-highlights skill compares it with the checkout to spot a stale install.

use std::path::Path;
use std::process::Command;

/// What `builtFrom` covers: the CLI, the core it links, and the workspace's dependency pins.
/// The gather-highlights skill and its allow rule in `.claude/settings.json` repeat this list.
const SOURCES: [&str; 4] = ["src-tauri/cli", "src-tauri/core", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];

fn main() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let git = |args: &[&str]| -> Option<String> {
        let out = Command::new("git").args(args).current_dir(&repo).output().ok()?;
        let text = String::from_utf8(out.stdout).ok()?.trim().to_owned();
        (out.status.success() && !text.is_empty()).then_some(text)
    };

    let mut log = vec!["log", "-1", "--format=%H", "--"];
    log.extend(SOURCES);
    let commit = git(&log).unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=STEAMREPLAY_BUILT_FROM={commit}");

    // The commit only moves when HEAD or its branch does: watch those, not the sources.
    let mut watched = vec!["HEAD".to_owned(), "packed-refs".to_owned()];
    watched.extend(git(&["symbolic-ref", "-q", "HEAD"]));
    for name in watched {
        if let Some(path) = git(&["rev-parse", "--path-format=absolute", "--git-path", &name]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
}
