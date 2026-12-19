//! The app's media work: export, preview, thumbnails and the clip editor's clip file. Analysis lives in `steamreplay-core`.

pub mod clip_export;
pub mod encoders;
pub mod export;
pub mod preview;
pub mod review_clip;
pub mod thumbs;

use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use steamreplay_core::media::ffmpeg::FfmpegPaths;

/// Shared state of the media commands: core's analysis state plus the encoder lists of the ffmpeg.
#[derive(Default)]
pub struct MediaState {
    core: steamreplay_core::media::MediaState,
    /// Encoder lists of the ffmpeg at that path.
    caps: Mutex<Option<(PathBuf, Arc<encoders::Capabilities>)>>,
}

impl Deref for MediaState {
    type Target = steamreplay_core::media::MediaState;

    fn deref(&self) -> &Self::Target {
        &self.core
    }
}

impl MediaState {
    pub fn set_ffmpeg(&self, paths: Option<FfmpegPaths>) {
        self.core.set_ffmpeg(paths);
        *self.caps.lock().expect("caps lock") = None;
    }

    /// The capabilities probed for `ffmpeg`, if they are cached.
    pub fn cached_caps(&self, ffmpeg: &Path) -> Option<Arc<encoders::Capabilities>> {
        self.caps.lock().expect("caps lock").as_ref().filter(|(p, _)| p == ffmpeg).map(|(_, c)| c.clone())
    }

    pub fn set_caps(&self, ffmpeg: &Path, caps: Arc<encoders::Capabilities>) {
        *self.caps.lock().expect("caps lock") = Some((ffmpeg.to_owned(), caps));
    }
}
