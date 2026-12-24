//! Opens a file in the program the system has set for it, or shows it in the file manager.

use std::path::Path;

use steamreplay_core::error::{AppError, AppResult, Message};

/// Plays the video `path` in the system's video player, which runs on without the app. Blocks: call
/// it off the main thread.
pub fn play(path: &Path) -> AppResult<()> {
    let opened = {
        #[cfg(target_os = "linux")]
        {
            launch(open::commands(path))
        }
        #[cfg(not(target_os = "linux"))]
        {
            tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
        }
    };
    opened.map_err(|e| AppError::Io(Message::new("The video player did not open", e)))
}

/// Shows the file `path` in the system's file manager. Blocks, as [`play`] does.
pub fn show_in_folder(path: &Path) -> AppResult<()> {
    if !path.is_file() {
        return Err(AppError::NotFound("The file is gone, or its drive is not connected".into()));
    }
    tauri_plugin_opener::reveal_item_in_dir(path)
        .map_err(|e| AppError::Io(Message::new("The file manager did not open", e.to_string())))
}

/// Starts the first of `launchers` that is installed and doesn't fail at once. Not through the
/// opener plugin: it would hand the AppImage's libraries on to the player, which can break it.
#[cfg(target_os = "linux")]
fn launch(launchers: Vec<std::process::Command>) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    /// A launcher that still runs after this has found a player; some wait until it is closed.
    const FAILS_WITHIN: Duration = Duration::from_secs(2);

    let mut failure = "no program to open files with is installed".to_owned();
    for mut launcher in launchers {
        steamreplay_core::media::ffmpeg::drop_appimage_libraries(&mut launcher);
        launcher.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
        let Ok(mut child) = launcher.spawn() else { continue };
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(()),
                Ok(Some(status)) => {
                    failure = format!("{} failed ({status})", launcher.get_program().to_string_lossy());
                    break;
                }
                Ok(None) if started.elapsed() < FAILS_WITHIN => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    // Collects its exit status, whenever that is.
                    std::thread::spawn(move || child.wait());
                    return Ok(());
                }
            }
        }
    }
    Err(failure)
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::process::Command;

    use super::*;

    fn sh(script: &str) -> Command {
        let mut c = Command::new("sh");
        c.args(["-c", script]);
        c
    }

    #[test]
    fn the_next_launcher_is_tried_when_one_is_missing_or_fails() {
        let dir = tempfile::tempdir().unwrap();
        let opened = |name: &str| dir.path().join(name);
        let touch = |name: &str| sh(&format!("touch '{}'", opened(name).display()));
        launch(vec![Command::new("no-such-launcher"), sh("exit 3"), touch("second"), touch("third")]).unwrap();
        assert!(opened("second").exists());
        assert!(!opened("third").exists(), "the file would open twice");
    }

    /// The file manager is not even asked, so this opens nothing on the dev's desktop.
    #[test]
    fn a_file_that_is_gone_can_not_be_shown() {
        let dir = tempfile::tempdir().unwrap();
        let err = show_in_folder(&dir.path().join("Ace.mp4")).unwrap_err();
        assert_eq!(err.full(), "The file is gone, or its drive is not connected");
    }

    #[test]
    fn a_file_that_nothing_opens_is_an_error() {
        assert!(launch(vec![sh("exit 3")]).unwrap_err().starts_with("sh failed"));
        assert!(launch(vec![Command::new("no-such-launcher")]).unwrap_err().contains("is installed"));
    }
}
