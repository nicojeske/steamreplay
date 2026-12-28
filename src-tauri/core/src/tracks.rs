//! The Tracks of a Nightcap Recording, and the volume of each in the preview.

use serde::{Deserialize, Serialize};
use specta::Type;

/// The stream numbers of a Recording's sounds: the Mix, which is a Steam Recording's only one, and
/// Nightcap's four Tracks. `TrackStream` in `src/lib/tracks.ts` is the same.
pub const MIX_STREAM: u8 = 1;
pub const GAME_STREAM: u8 = 2;
pub const MIC_STREAM: u8 = 3;
pub const VOICE_STREAM: u8 = 4;
pub const OTHER_STREAM: u8 = 5;
/// The Tracks, in stream order.
pub const TRACK_STREAMS: [u8; 4] = [GAME_STREAM, MIC_STREAM, VOICE_STREAM, OTHER_STREAM];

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
