//! The clip videos downloaded from Fireshare, in a folder of their own in the preview cache. The clip
//! editor says which it needs now, the open one and the one after it: those the cache never removes, and
//! only those are downloaded.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tokio_util::sync::CancellationToken;

use steamreplay_core::media::pyramid::cache_stem;

/// The folder in the preview cache.
pub const DIR: &str = "downloads";

pub struct Downloads {
    dir: PathBuf,
    /// The clips needed now, by video id, each with what stops its download.
    needed: Mutex<HashMap<String, CancellationToken>>,
    /// Held by the download that runs: one at a time, and never two into the same file.
    pub turn: tokio::sync::Mutex<()>,
}

impl Downloads {
    pub fn new(cache_root: &Path) -> Self {
        Self { dir: cache_root.join(DIR), needed: Mutex::default(), turn: tokio::sync::Mutex::default() }
    }

    /// Where the video of a clip on `server` goes; `None` if `video_id` can't be one.
    pub fn path(&self, server: &str, video_id: &str) -> Option<PathBuf> {
        let hex = !video_id.is_empty() && video_id.bytes().all(|b| b.is_ascii_hexdigit());
        hex.then(|| self.dir.join(format!("{video_id}-{}.mp4", &cache_stem(server)[..8])))
    }

    /// The clips needed from now on, in place of the ones before. Downloads of any others stop.
    pub fn need(&self, video_ids: &[String]) {
        let mut needed = self.needed.lock().expect("needed lock");
        needed.retain(|id, download| {
            let keep = video_ids.contains(id);
            if !keep {
                download.cancel();
            }
            keep
        });
        for id in video_ids {
            needed.entry(id.clone()).or_default();
        }
    }

    /// Stops the download of this clip once nobody needs it any more; `None` if nobody does now.
    pub fn token(&self, video_id: &str) -> Option<CancellationToken> {
        self.needed.lock().expect("needed lock").get(video_id).cloned()
    }

    /// Whether `file` belongs to a clip needed now: its video, or what is there of it.
    pub fn is_needed(&self, file: &Path) -> bool {
        let id = file.file_name().and_then(|n| n.to_str()?.split_once('-')).map(|(id, _)| id);
        file.parent() == Some(&self.dir)
            && id.is_some_and(|id| self.needed.lock().expect("needed lock").contains_key(id))
    }

    /// Whether `path` is a finished video in this folder, and not one that only leads elsewhere.
    pub fn has(&self, path: &Path) -> bool {
        path.parent() == Some(&self.dir)
            && path.extension().is_some_and(|e| e == "mp4")
            && std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVER: &str = "https://clips.example.com";

    #[test]
    fn a_clip_has_one_file_per_server() {
        let downloads = Downloads::new(Path::new("/cache"));
        let path = downloads.path(SERVER, "ab12").unwrap();
        assert!(path.starts_with("/cache/downloads") && path.extension().is_some_and(|e| e == "mp4"), "{path:?}");
        assert_eq!(downloads.path(SERVER, "ab12"), Some(path.clone()));
        assert_ne!(downloads.path("https://other.example", "ab12"), Some(path.clone()));
        assert_ne!(downloads.path(SERVER, "ab13"), Some(path));
        for odd in ["", "../ab12", "ab/12", "ab-12", "zz", "ab12.mp4"] {
            assert_eq!(downloads.path(SERVER, odd), None, "{odd:?}");
        }
    }

    #[test]
    fn has_only_finished_videos_in_its_own_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let downloads = Downloads::new(tmp.path());
        let video = downloads.path(SERVER, "ab12").unwrap();
        let dir = video.parent().unwrap();
        assert!(!downloads.has(&video), "it isn't there");
        std::fs::create_dir_all(dir.join("ab")).unwrap();
        std::fs::create_dir_all(dir.join("ef56.mp4")).unwrap();
        std::fs::create_dir_all(tmp.path().join("clips")).unwrap();
        let files = [&video, &video.with_extension("part"), &video.with_extension("etag")];
        let elsewhere = [&tmp.path().join("cd34.mp4"), &tmp.path().join("clips/cd34.mp4"), &dir.join("ab/cd34.mp4")];
        for file in files.iter().chain(&elsewhere) {
            std::fs::write(file, "x").unwrap();
        }
        assert!(downloads.has(&video));
        for no in [
            video.with_extension("part"),
            video.with_extension("etag"),
            dir.to_owned(),
            dir.join("ef56.mp4"),
            dir.join("ab/cd34.mp4"),
            dir.join("../cd34.mp4"),
            dir.join("../clips/cd34.mp4"),
            dir.join("ab/../../cd34.mp4"),
            dir.join("..").join("downloads").join(video.file_name().unwrap()),
            tmp.path().join("cd34.mp4"),
            tmp.path().join("clips/cd34.mp4"),
            PathBuf::from(video.file_name().unwrap()),
            PathBuf::from("/etc/passwd"),
            PathBuf::new(),
        ] {
            assert!(!downloads.has(&no), "{no:?}");
        }
        #[cfg(unix)]
        {
            let link = dir.join("cd34.mp4");
            std::os::unix::fs::symlink(tmp.path().join("cd34.mp4"), &link).unwrap();
            assert!(!downloads.has(&link), "a link leads out of the folder");
        }
    }

    #[test]
    fn a_download_is_allowed_while_its_clip_is_needed() {
        let downloads = Downloads::new(Path::new("/cache"));
        assert!(downloads.token("ab12").is_none());
        downloads.need(&["ab12".into(), "cd34".into()]);
        let (open, ahead) = (downloads.token("ab12").unwrap(), downloads.token("cd34").unwrap());
        downloads.need(&["cd34".into(), "ef56".into()]);
        assert!(open.is_cancelled());
        assert!(downloads.token("ab12").is_none());
        assert!(!ahead.is_cancelled(), "the clip fetched ahead was opened");
        downloads.need(&["ab12".into()]);
        assert!(ahead.is_cancelled());
        assert!(!downloads.token("ab12").unwrap().is_cancelled(), "back again");
    }
}
