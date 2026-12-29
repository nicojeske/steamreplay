//! The Tracks of a Nightcap Recording and of a Clip from it, and the volume of each in the preview.

use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};
use crate::media::ffmpeg::{self, FfmpegPaths};

/// The stream numbers of a Recording's sounds: the Mix, which is a Steam Recording's only one, and
/// Nightcap's four Tracks. `TrackStream` in `src/lib/tracks.ts` is the same.
pub const MIX_STREAM: u8 = 1;
pub const GAME_STREAM: u8 = 2;
pub const MIC_STREAM: u8 = 3;
pub const VOICE_STREAM: u8 = 4;
pub const OTHER_STREAM: u8 = 5;
/// The Tracks, in stream order.
pub const TRACK_STREAMS: [u8; 4] = [GAME_STREAM, MIC_STREAM, VOICE_STREAM, OTHER_STREAM];

/// The names of the audio streams of a Clip with Tracks, in their order. Fireshare knows such a Clip by them (its
/// ADR 0003, `docs/adr/0003-stream-names-declare-tracks.md` in nicojeske/fireshare), so they never change.
pub const CLIP_STREAM_NAMES: [&str; 5] = ["Mix", "Game", "Mic", "Voice", "Other"];

/// What ffprobe says of an audio stream.
#[derive(Deserialize)]
struct AudioStream {
    codec_name: Option<String>,
    disposition: Disposition,
    #[serde(default)]
    tags: Tags,
}

#[derive(Deserialize)]
struct Disposition {
    default: u8,
}

#[derive(Default, Deserialize)]
struct Tags {
    handler_name: Option<String>,
}

#[derive(Deserialize)]
struct AudioStreams {
    streams: Vec<AudioStream>,
}

/// Whether the Clip `file` has Tracks: exactly five AAC audio streams named as [`CLIP_STREAM_NAMES`], in that order,
/// and only the first, the Mix, marked default. Any other file has one sound.
pub async fn has_tracks(paths: &FfmpegPaths, file: &Path, cancel: &CancellationToken) -> AppResult<bool> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-v", "error", "-select_streams", "a", "-of", "json", "-show_entries"])
        .arg("stream=codec_name:stream_disposition=default:stream_tags=handler_name")
        .arg(file);
    let out = ffmpeg::run(cmd, None, None, cancel).await?;
    let AudioStreams { streams } = serde_json::from_slice(&out)
        .map_err(|e| AppError::Ffmpeg(format!("audio streams of {}: {e}", file.display()).into()))?;
    Ok(streams.len() == CLIP_STREAM_NAMES.len()
        && streams.iter().zip(CLIP_STREAM_NAMES).enumerate().all(|(i, (stream, name))| {
            stream.codec_name.as_deref() == Some("aac")
                && stream.tags.handler_name.as_deref() == Some(name)
                && (stream.disposition.default == 1) == (i == 0)
        }))
}

/// One of the four Tracks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Track {
    Game,
    Mic,
    Voice,
    Other,
}

/// The volumes of the four Tracks in the preview, in percent, 100 being the Track as it was recorded.
/// Clips take no notice of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackVolumes {
    pub game: u8,
    pub mic: u8,
    pub voice: u8,
    pub other: u8,
}

impl Default for TrackVolumes {
    fn default() -> Self {
        Self { game: 100, mic: 100, voice: 100, other: 100 }
    }
}
