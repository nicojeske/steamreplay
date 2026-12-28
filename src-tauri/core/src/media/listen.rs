//! Which sound of a recording an analysis reads: its one sound, or Nightcap's separate Tracks.

use std::borrow::Cow;

use crate::steam::recordings::SessionDetail;
use crate::tracks::{GAME_STREAM, MIC_STREAM, MIX_STREAM, OTHER_STREAM, Track, VOICE_STREAM};

/// A sound of a recording, made of one or more of its streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listen {
    /// Stream 1: the only sound of a Steam Recording, and all of Nightcap's Tracks together.
    Mix,
    /// The Game Track alone.
    Game,
    /// The Mic Track alone: what the person who recorded says.
    Mic,
    /// The Voice Track alone: what the others say in the voice chat.
    Voice,
    /// The Other Track alone.
    Other,
    /// Mic and Voice added together: everyone, without the game and the music.
    MicAndVoice,
}

impl Listen {
    /// Where laughs and shouts are looked for: the people, without the game where that can be told apart.
    pub fn for_sounds(detail: &SessionDetail) -> Self {
        if detail.separate_tracks { Self::MicAndVoice } else { Self::Mix }
    }

    /// Where crashes are looked for, when that isn't [`Self::for_sounds`]: explosions are on the Game Track, so
    /// they take a pass over the Mix of their own. Only the CLI reads the crash curve, so only it runs that.
    pub fn for_crashes(detail: &SessionDetail) -> Option<Self> {
        detail.separate_tracks.then_some(Self::Mix)
    }

    /// What is transcribed, each on its own.
    pub fn for_speech(detail: &SessionDetail) -> &'static [Self] {
        if detail.separate_tracks { &[Self::Mic, Self::Voice] } else { &[Self::Mix] }
    }

    /// The numbers of its streams.
    pub fn streams(self) -> &'static [u8] {
        match self {
            Self::Mix => &[MIX_STREAM],
            Self::Game => &[GAME_STREAM],
            Self::Mic => &[MIC_STREAM],
            Self::Voice => &[VOICE_STREAM],
            Self::Other => &[OTHER_STREAM],
            Self::MicAndVoice => &[MIC_STREAM, VOICE_STREAM],
        }
    }

    /// What a cache made from this sound of recording `session_id` is keyed by, in place of the
    /// recording's id: the id itself for the Mix, so a cache of one sound is never taken for another's.
    pub fn cache_id(self, session_id: &str) -> Cow<'_, str> {
        let sound = match self {
            Self::Mix => return session_id.into(),
            Self::Game => "game",
            Self::Mic => "mic",
            Self::Voice => "voice",
            Self::Other => "other",
            Self::MicAndVoice => "mic+voice",
        };
        format!("{session_id}|{sound}").into()
    }
}

impl From<Track> for Listen {
    fn from(track: Track) -> Self {
        match track {
            Track::Game => Self::Game,
            Track::Mic => Self::Mic,
            Track::Voice => Self::Voice,
            Track::Other => Self::Other,
        }
    }
}
