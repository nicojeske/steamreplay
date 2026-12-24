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
/// video, which have no file, are [`AppError::Conflict`]. An error says only the reason, as the caller knows the title.
/// A video that is out of date is found like any other.
pub fn find(data_dir: &Path, recording: &str, of: &ClipOf) -> AppResult<PathBuf> {
    let file = highlights::load(data_dir, recording)?;
    let path = match of {
        ClipOf::Highlight(id) => {
            let record = file
                .records
                .iter()
                .find(|r| &r.id == id)
                .ok_or_else(|| AppError::NotFound("It is not on record any more".into()))?;
            if record.status != Status::Kept {
                return Err(AppError::Conflict("It is not kept, so it has no clip".into()));
            }
            record.clip.as_deref().map(|clip| highlights::named_clip(data_dir, clip))
        }
        ClipOf::Gag(id) => {
            let gag = gag_video::find_gag(&file, recording, id)?;
            let video = highlights::gag_video_path(data_dir, recording, gag)
                .ok_or_else(|| AppError::Conflict("It has no video yet".into()))?;
            Some(video)
        }
    };
    path.filter(|p| p.is_file())
        .ok_or_else(|| AppError::NotFound("The file is gone, or its drive is not connected".into()))
}
