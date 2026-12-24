//! The files that kept highlights and gag videos are in. The app asks by record or gag, as only the
//! core knows how a stored name becomes a path.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::gag_video;
use crate::highlights::{self, Status};

/// What a clip belongs to, by its id in the recording's highlights file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind", content = "id")]
pub enum ClipOf {
    Highlight(String),
    Gag(String),
}

/// The file of the clip or video `of` of `recording`, whose footage Steam may have deleted by now. An unknown
/// id and a file that is gone are [`AppError::NotFound`]; a record that isn't kept and a gag without a
/// video, which have no file, are [`AppError::Conflict`]. All but the unknown id name it by its title.
/// A video that is out of date is found like any other.
pub fn find(data_dir: &Path, recording: &str, of: &ClipOf) -> AppResult<PathBuf> {
    let file = highlights::load(data_dir, recording)?;
    let (path, what, title) = match of {
        ClipOf::Highlight(id) => {
            let record = file.records.iter().find(|r| &r.id == id).ok_or_else(|| {
                AppError::NotFound(format!("highlight {id} of {recording} is not on record (any more)"))
            })?;
            if record.status != Status::Kept {
                return Err(AppError::Conflict(format!("“{}” is not kept, so it has no clip", record.title)));
            }
            (record.clip.as_deref().map(|clip| highlights::named_clip(data_dir, clip)), "clip", &record.title)
        }
        ClipOf::Gag(id) => {
            let gag = gag_video::find_gag(&file, recording, id)?;
            let video = highlights::gag_video_path(data_dir, recording, gag)
                .ok_or_else(|| AppError::Conflict(format!("“{}” has no video yet", gag.title)))?;
            (Some(video), "video", &gag.title)
        }
    };
    path.filter(|p| p.is_file())
        .ok_or_else(|| AppError::NotFound(format!("The {what} of “{title}” is gone or its drive is not connected")))
}
