//! The volume of each Track of a Nightcap Recording, for what plays and exports it.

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

/// The volumes of the four Tracks in percent, 100 being the Track as it was recorded.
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

impl TrackVolumes {
    /// Whether these give the Mix, which Nightcap makes by adding up the four Tracks as they are.
    pub fn is_mix(self) -> bool {
        self == Self::default()
    }

    /// The stream of each Track, with the factor its samples are multiplied by.
    pub fn gains(self) -> [(u8, f64); 4] {
        let [game, mic, voice, other] = TRACK_STREAMS;
        [(game, gain(self.game)), (mic, gain(self.mic)), (voice, gain(self.voice)), (other, gain(self.other))]
    }
}

/// Squared, as the preview's own volume is. The preview's sliders use the same (`trackGain` in `src/lib/tracks.ts`).
fn gain(percent: u8) -> f64 {
    (f64::from(percent.min(100)) / 100.0).powi(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_tracks_as_recorded_are_the_mix() {
        assert!(TrackVolumes::default().is_mix());
        assert!(!TrackVolumes { other: 99, ..Default::default() }.is_mix());
    }

    #[test]
    fn each_track_has_its_stream_and_gain() {
        let volumes = TrackVolumes { game: 0, mic: 100, voice: 50, other: 200 };
        assert_eq!(volumes.gains(), [(2, 0.0), (3, 1.0), (4, 0.25), (5, 1.0)]);
    }
}
