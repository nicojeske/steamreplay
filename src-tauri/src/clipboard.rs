//! Puts files on the system's clipboard, for pasting into a chat or a file manager. Text goes
//! through Tauri's clipboard plugin, which can't do files.

use std::path::Path;
use std::sync::{Mutex, PoisonError};

use steamreplay_core::error::{AppError, AppResult};

/// The app's one clipboard object, made with the first copy. On X11 what was copied is gone once
/// its owner is, so this stays for as long as the app runs.
#[derive(Default)]
pub struct FileClipboard(Mutex<Option<arboard::Clipboard>>);

impl FileClipboard {
    /// Puts the file itself on the clipboard, not its path. If it is gone, the clipboard stays as it was.
    /// Blocks: call it off the main thread.
    pub fn copy_file(&self, path: &Path) -> AppResult<()> {
        if !path.is_file() {
            let name = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy();
            return Err(AppError::NotFound(format!(
                "Could not copy the clip: {name} is gone or its drive is not connected"
            )));
        }
        let failed = |e: arboard::Error| AppError::Io(format!("Could not copy the clip: {e}"));
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let clipboard = match &mut *held {
            Some(clipboard) => clipboard,
            none => none.insert(arboard::Clipboard::new().map_err(failed)?),
        };
        // There arboard adds the file to what was copied before, so a chat could paste the old text.
        if cfg!(windows) {
            clipboard.clear().map_err(failed)?;
        }
        clipboard.set().file_list(&[path]).map_err(failed)
    }

    /// For the app's end, which doesn't drop its state: hands the copied file over to the desktop's
    /// clipboard manager, if there is one (X11).
    pub fn close(&self) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The clipboard is not even opened, so this needs no display and can't touch the dev's.
    #[test]
    fn a_missing_file_is_an_error_and_leaves_the_clipboard_alone() {
        let dir = tempfile::tempdir().unwrap();
        let clipboard = FileClipboard::default();
        let err = clipboard.copy_file(&dir.path().join("Grüße aus Köln.mp4")).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
        assert_eq!(
            err.to_string(),
            "Could not copy the clip: Grüße aus Köln.mp4 is gone or its drive is not connected"
        );
        assert!(clipboard.0.lock().unwrap().is_none());
    }
}
