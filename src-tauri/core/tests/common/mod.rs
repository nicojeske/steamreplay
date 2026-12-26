//! What several of core's test files need.

use steamreplay_core::media::ffmpeg;

/// Where ffmpeg is; `None` without it, and the test that asked returns.
pub fn ffmpeg_or_skip() -> Option<ffmpeg::FfmpegPaths> {
    match ffmpeg::locate(None) {
        Ok(paths) => Some(paths),
        Err(e) => {
            eprintln!("ffmpeg not found, skipping ({e})");
            None
        }
    }
}
