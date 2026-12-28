//! How the ranges of a Recording are kept on disk, in its highlights file and its export log.
//!
//! The app and the CLI speak of **video time**: seconds from the first chunk on disk. That chunk changes
//! when the oldest footage is trimmed, so what is stored counts from the **Recording's start** (its first
//! chunk ever), which never moves. The two are apart by the Recording's offset
//! ([`SessionSummary::offset_s`]): `stored = video time + offset`. Every function that takes or returns
//! ranges takes the offset its caller's video time has. That is the offset of the detail the caller
//! works with, also when the Recording was trimmed since; `0.0` asks for the times as stored.
//!
//! A range in trimmed footage has negative video time.
//!
//! Older files hold video time. [`migrate`] converts them once, when their Recording is seen on disk;
//! until then their times are read and written as they are, whatever offset a caller gives.

use std::fs::File;
use std::path::Path;

use serde::Deserialize;

use crate::steam::recordings::SessionSummary;
use crate::{highlights, ledger};

/// Brings the stored ranges of `session` up to date, if they are of an older version: what is shown now
/// stays where it is. Call it wherever a Recording was found on disk, before its ranges are read.
/// A file that can't be converted stays as it is, with a warning: reading it says what is wrong.
pub fn migrate(data_dir: &Path, session: &SessionSummary) {
    if !session.offset_known {
        return;
    }
    let (id, offset_s) = (&session.id, session.offset_s);
    for (what, done) in [
        ("highlights", highlights::migrate(data_dir, id, offset_s)),
        ("exports", ledger::migrate(data_dir, id, offset_s)),
    ] {
        match done {
            Ok(true) => log::info!("the {what} of {id} now count from its start, {offset_s} s before its footage"),
            Ok(false) => {}
            Err(e) => log::warn!("left the {what} of {id} as they are: {}", e.full()),
        }
    }
}

/// `t` moved by `by_s`, to the microsecond, so that moving it back gives `t` again.
pub(crate) fn moved(t: f64, by_s: f64) -> f64 {
    if by_s == 0.0 { t } else { ((t + by_s) * 1e6).round() / 1e6 }
}

/// The `version` of a stored file, without reading the rest; `None` when `data` doesn't say.
pub(crate) fn version_of(data: &[u8]) -> Option<u32> {
    #[derive(Deserialize)]
    struct Versioned {
        version: u32,
    }
    serde_json::from_slice::<Versioned>(data).ok().map(|v| v.version)
}

/// Held from reading a stored file until its new content is written, so that the app, the CLI and a
/// gather run don't write over each other's changes. Dropping it lets the next one go on.
#[must_use]
pub(crate) struct WriteLock {
    _file: Option<File>,
}

/// The lock file in the data folder. Only an OS lock on it counts: a killed holder frees it, and the
/// file itself stays and means nothing.
const LOCK_FILE: &str = "stored-ranges.lock";

/// Waits for the other writers of `data_dir`'s stored files. Held for a few milliseconds at a time and
/// never taken twice by one caller. On a drive that can't lock, it goes on without.
pub(crate) fn lock(data_dir: &Path) -> WriteLock {
    let path = data_dir.join(LOCK_FILE);
    let locked = std::fs::create_dir_all(data_dir)
        .and_then(|()| File::options().create(true).truncate(false).write(true).open(&path))
        .and_then(|file| file.lock().map(|()| file));
    WriteLock { _file: locked.inspect_err(|e| log::warn!("writing without a lock ({}): {e}", path.display())).ok() }
}
