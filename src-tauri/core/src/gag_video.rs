//! The gag video of a running gag (ADR 0005): which clips it is made of, where the file goes,
//! whether it is out of date and what an upload of it says. The joining itself is the app's
//! (`clip_export::join`); this is what it is told to join and what is stored about the result.

use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::highlights::{self, Gag, HighlightRecord, HighlightsFile, Status};

/// What "Make video" joins.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub title: String,
    /// The kept members, in time order.
    pub members: Vec<String>,
    /// Their clips, in the same order.
    pub clips: Vec<PathBuf>,
    /// The video file: the highlights folder's `clips`, next to the clips; an earlier video is replaced.
    pub out: PathBuf,
}

/// What an upload of the video says.
#[derive(Debug, Clone, PartialEq)]
pub struct UploadDetails {
    pub video: PathBuf,
    pub title: String,
    /// Fireshare tag names: everyone tagged on the kept members, once each.
    pub people: Vec<String>,
}

/// The kept members of `gag`, in time order.
fn kept_members<'a>(file: &'a HighlightsFile, gag: &Gag) -> Vec<&'a HighlightRecord> {
    let mut kept: Vec<&HighlightRecord> = gag
        .members
        .iter()
        .filter_map(|id| file.records.iter().find(|r| &r.id == id))
        .filter(|r| r.status == Status::Kept)
        .collect();
    kept.sort_by(|a, b| a.start_s().total_cmp(&b.start_s()));
    kept
}

pub(crate) fn find_gag<'a>(file: &'a HighlightsFile, recording: &str, id: &str) -> AppResult<&'a Gag> {
    file.gags
        .iter()
        .find(|g| g.id == id)
        .ok_or_else(|| AppError::NotFound(format!("running gag {id} of {recording} is not on record (any more)")))
}

/// What the video of gag `gag` of `recording` is made from. The gag needs at least 2 kept
/// members ([`AppError::Conflict`] otherwise), and each needs its clip file: a missing one fails
/// with [`AppError::NotFound`] naming that member, so no partial video is made.
pub fn plan(data_dir: &Path, recording: &str, gag: &str) -> AppResult<Plan> {
    let file = highlights::load(data_dir, recording)?;
    let found = find_gag(&file, recording, gag)?;
    let kept = kept_members(&file, found);
    if kept.len() < 2 {
        return Err(AppError::Conflict(format!(
            "“{}” has {} kept member(s); a video needs at least 2",
            found.title,
            kept.len()
        )));
    }
    let mut clips = Vec::with_capacity(kept.len());
    for member in &kept {
        let clip = member.clip.as_deref().map(PathBuf::from).filter(|c| c.is_file()).ok_or_else(|| {
            AppError::NotFound(format!("the clip of “{}” ({}) is missing; no video was made", member.title, member.id))
        })?;
        clips.push(clip);
    }
    Ok(Plan {
        title: found.title.clone(),
        members: kept.iter().map(|r| r.id.clone()).collect(),
        clips,
        out: highlights::clip_path(data_dir, recording, gag),
    })
}

/// What an upload of the video of gag `gag` says, as the gag and its members are now. The video
/// file must exist ([`AppError::Conflict`] otherwise: make it first).
pub fn upload_details(data_dir: &Path, recording: &str, gag: &str) -> AppResult<UploadDetails> {
    let file = highlights::load(data_dir, recording)?;
    let found = find_gag(&file, recording, gag)?;
    let video = match highlights::gag_video_path(data_dir, recording, found) {
        Some(video) if video.is_file() => video,
        _ => return Err(AppError::Conflict(format!("“{}” has no video yet; make it first", found.title))),
    };
    let mut people: Vec<String> = Vec::new();
    for person in kept_members(&file, found).into_iter().flat_map(|r| &r.people) {
        if !people.contains(person) {
            people.push(person.clone());
        }
    }
    Ok(UploadDetails { video, title: found.title.clone(), people })
}

/// The ids of the gags of `file` whose video is out of date: its kept members are not the ones it
/// was made from, a member's clip is newer than it, or the file is gone. A gag without a video is
/// not listed.
pub fn stale_videos(data_dir: &Path, recording: &str, file: &HighlightsFile) -> Vec<String> {
    file.gags.iter().filter(|g| is_stale(data_dir, recording, file, g)).map(|g| g.id.clone()).collect()
}

fn is_stale(data_dir: &Path, recording: &str, file: &HighlightsFile, gag: &Gag) -> bool {
    let Some(video) = highlights::gag_video_path(data_dir, recording, gag) else { return false };
    let Ok(made) = std::fs::metadata(video).and_then(|m| m.modified()) else { return true };
    let kept = kept_members(file, gag);
    if kept.iter().map(|r| r.id.as_str()).ne(gag.video_members.iter().map(String::as_str)) {
        return true;
    }
    kept.iter().any(|r| {
        let clip = r.clip.as_deref().and_then(|c| std::fs::metadata(c).and_then(|m| m.modified()).ok());
        clip.is_none_or(|t| t > made)
    })
}
