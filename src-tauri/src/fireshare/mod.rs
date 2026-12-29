//! Uploads to a Fireshare server with an API token (M10), which the app can get itself by
//! connecting (M12).

pub mod client;
pub mod config;
pub mod connect;
pub mod hash;
mod review;
mod review_video;
#[cfg(test)]
pub(crate) mod test_server;
pub mod you;

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use specta::Type;
use steamreplay_core::highlights::Kind;

pub use client::Client;
pub use review_video::ETAG;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: u32,
    pub name: String,
    /// CSS colour, e.g. `#ff5500`.
    pub color: Option<String>,
}

/// Uploads of this game go to `folder` on the server.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderRule {
    pub folder: String,
    pub game_id: u32,
}

/// What an upload may name, from `/api/upload/token/options`.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FireshareOptions {
    pub default_folder: Option<String>,
    pub games: Vec<Game>,
    pub tags: Vec<Tag>,
    pub folder_rules: Vec<FolderRule>,
    /// Every Person, by name; empty from a Fireshare that lists none.
    pub persons: Vec<Person>,
}

#[derive(Debug, Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UploadMeta {
    pub title: Option<String>,
    pub game_id: Option<u32>,
    pub tag_ids: Vec<u32>,
    /// The folder of the game's folder rule; `None` for the server's default folder.
    pub folder: Option<String>,
    /// Not the window's to say: the job that uploads fills it in.
    #[serde(skip)]
    #[specta(skip)]
    pub facts: ClipFacts,
}

/// What SteamReplay knows of a Clip by itself and tells Fireshare with its upload. Each is optional.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ClipFacts {
    /// The "You are" Person's id on this server, for a Clip with Tracks: who is on its Mic.
    pub recorder_id: Option<u32>,
    /// When the first frame was recorded ([`steamreplay_core::steam::recordings::recorded_at`]).
    pub recorded_at: Option<String>,
    /// Why it was picked, Fireshare's Source Note: a Highlight's own, of a gag video only the reason.
    pub kind: Option<Kind>,
    pub reason: Option<String>,
    pub quote: Option<String>,
}

impl ClipFacts {
    /// The form fields, by the names Fireshare gives them; what is unknown or blank is left out.
    pub fn fields(&self) -> impl Iterator<Item = (&'static str, Cow<'_, str>)> {
        [
            ("recorder_id", self.recorder_id.map(|id| Cow::from(id.to_string()))),
            ("recordedAt", self.recorded_at.as_deref().map(Cow::from)),
            ("kind", self.kind.map(|kind| Cow::from(kind.name()))),
            ("reason", self.reason.as_deref().map(Cow::from)),
            ("quote", self.quote.as_deref().map(Cow::from)),
        ]
        .into_iter()
        .filter_map(|(name, value)| Some((name, value.filter(|v| !v.trim().is_empty())?)))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UploadResult {
    pub video_id: String,
    /// `<server>/w/<video id>`.
    pub url: String,
    /// The server already had this clip; nothing was uploaded.
    pub duplicate: bool,
}

/// The server and whether a token is stored. The token itself never goes to the webview.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FireshareConfig {
    pub url: Option<String>,
    pub has_token: bool,
}

/// What a test of the connection found: the token's user, or that the server rejected the token.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TokenCheck {
    Connected { user: String },
    Rejected { message: String },
}

/// A started connection: the code to show and the page to approve it on.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInfo {
    pub user_code: String,
    pub verification_url: String,
}

/// Where an enrichment step of a clip (Scribe, Gemini, …) stands on Fireshare.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Running,
    Done,
    Failed,
}

/// A held clip's Review state on Fireshare.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ReviewState {
    AwaitingReview,
    Reviewed,
    Skipped,
}

/// One clip's answer from the batch review-state route. No `scribe_status` means no scribe row; no
/// `review_state` means the clip was never held (or has none yet).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipReviewState {
    pub video_id: String,
    pub scribe_status: Option<StepStatus>,
    pub review_state: Option<ReviewState>,
    pub has_correction: bool,
}

/// The review states of a batch of clips. `supported: false`: the connected Fireshare has no
/// review support, so `clips` is empty and that is no error. `token_queue`: it lets an API token read
/// the clips awaiting review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewStates {
    pub supported: bool,
    pub token_queue: bool,
    pub clips: Vec<ClipReviewState>,
}

/// A clip awaiting review, whoever uploaded it.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueuedClip {
    pub video_id: String,
    /// `<server>/w/<video id>`.
    pub url: String,
    pub title: Option<String>,
    /// Who uploaded it (display name).
    pub uploader: Option<String>,
    /// Uploaded through the connected account.
    pub own: bool,
    pub game: Option<String>,
    /// Seconds, uncut.
    #[specta(type = Option<specta_typescript::Number>)]
    pub duration: Option<f64>,
    /// Since when it waits.
    pub held_at: Option<String>,
    pub has_correction: bool,
    /// Who else has it open for review now (display names); never the connected account.
    pub reviewing: Vec<String>,
}

/// How Fireshare names a Speaker of a Clip transcript: a confirmed Person, a suggested one (not
/// part of the Correction until someone accepts it), or none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SpeakerStatus {
    Confirmed,
    Suggested,
    Anonymous,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSpeaker {
    /// `speaker_0`, `speaker_1`, …
    pub label: String,
    /// The Person's name, confirmed or suggested.
    pub name: Option<String>,
    pub person_id: Option<u32>,
    pub status: SpeakerStatus,
    /// How sure the suggestion is, 0–1.
    #[specta(type = Option<specta_typescript::Number>)]
    pub score: Option<f64>,
    /// Fireshare has the Speaker's voice (an embedded Speaker row with this label), so it can
    /// suggest a Person. A Speaker split off or added in an editor has none.
    pub has_voice: bool,
}

/// A Person a Speaker can be named as.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: u32,
    pub name: String,
}

/// A clip's Speakers as Fireshare names them now, and every Person to pick from (by name).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerList {
    pub speakers: Vec<TranscriptSpeaker>,
    pub persons: Vec<Person>,
}

/// A word of a Clip transcript; times in seconds of the clip.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptWord {
    pub text: String,
    #[specta(type = specta_typescript::Number)]
    pub start: f64,
    #[specta(type = specta_typescript::Number)]
    pub end: f64,
    pub speaker: String,
    /// Scribe's confidence; `None` once someone touched the word.
    #[specta(type = Option<specta_typescript::Number>)]
    pub logprob: Option<f64>,
    /// Scribe was unsure and nobody has touched it since.
    pub unsure: bool,
}

/// A clip's Correction: a new id each time one is started.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionMeta {
    pub id: String,
    /// Goes up with every save and naming; `None` from a Fireshare before 1.19, which keeps none.
    pub revision: Option<u32>,
    pub created_at: Option<String>,
    /// Who saved it last (display name).
    pub saved_by: Option<String>,
    pub saved_at: Option<String>,
}

/// The effective Clip transcript: the Correction if there is one, else Scribe's.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipTranscript {
    pub language: Option<String>,
    pub speakers: Vec<TranscriptSpeaker>,
    pub words: Vec<TranscriptWord>,
    /// Fireshare made it from the clip's Tracks, so its `mic` is the clip's Recorder. `false` from the
    /// Mix, and from a Fireshare before 1.22, which doesn't say.
    pub from_tracks: bool,
    pub correction: Option<CorrectionMeta>,
    /// Names the transcription these words are, for the save that starts a Correction. `None` when they
    /// are a Correction's, and from a Fireshare before 1.22, which names none.
    pub transcription: Option<String>,
}

/// Laughter Scribe heard, in seconds of the clip. Not part of a Correction.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Laughter {
    #[specta(type = specta_typescript::Number)]
    pub start: f64,
    #[specta(type = specta_typescript::Number)]
    pub end: f64,
}

/// An enrichment step of a clip and its status.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipStep {
    pub name: String,
    pub status: StepStatus,
}

/// A clip's Review state and the Correction's last save. `state: None`: the clip has none.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipReview {
    pub state: Option<ReviewState>,
    /// Who set the state (display name); `None` when it was automatic.
    pub by: Option<String>,
    pub at: Option<String>,
    pub automatic: bool,
    pub saved_by: Option<String>,
    pub saved_at: Option<String>,
}

/// What the clip editor reads of a clip's Clip Context.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipContext {
    pub title: Option<String>,
    /// Seconds.
    #[specta(type = Option<specta_typescript::Number>)]
    pub duration: Option<f64>,
    /// `None` while the clip has no Transcript (Scribe not done, failed, or no audio).
    pub transcript: Option<ClipTranscript>,
    pub laughter: Vec<Laughter>,
    pub steps: Vec<ClipStep>,
    pub review: ClipReview,
}

/// A word of a Correction save. `logprob` goes only with words nobody touched.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionWord {
    pub text: String,
    #[specta(type = specta_typescript::Number)]
    pub start: f64,
    #[specta(type = specta_typescript::Number)]
    pub end: f64,
    pub speaker: String,
    #[specta(type = Option<specta_typescript::Number>)]
    pub logprob: Option<f64>,
}

/// The transcription the words of a save are from.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LoadedTranscription {
    /// The `transcription` of the transcript that was loaded; `None` if the clip had no transcript.
    pub id: Option<String>,
}

/// A whole Correction save: every word and the Speakers' Persons. `extends`: the Correction this
/// save builds on, `None` to start one.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionSave {
    pub extends: Option<String>,
    /// The revision of `extends` the save was made on. `None` when it starts a Correction, or when
    /// Fireshare keeps no revisions.
    pub revision: Option<u32>,
    /// For a save that starts a Correction: what was loaded. `None` when Fireshare names no
    /// transcriptions, so that it isn't told one either.
    pub transcription: Option<LoadedTranscription>,
    pub words: Vec<CorrectionWord>,
    pub persons: std::collections::BTreeMap<String, Option<u32>>,
    /// For a save that starts a Correction: the Speakers whose name the editor left as it was. A
    /// Fireshare that keeps revisions isn't told them, so each keeps the name it has by then.
    pub untouched: Vec<String>,
}

/// Whether `id` can be a clip's video id, which goes into URLs and file names.
pub fn is_video_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The Correction a revert is based on: the one that was loaded, at its revision.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionBase {
    pub id: String,
    pub revision: u32,
}

/// A stored Correction save.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedCorrection {
    pub correction: CorrectionMeta,
    /// The names Fireshare kept when the save started the Correction: label → Person id.
    pub kept_persons: std::collections::BTreeMap<String, u32>,
}

/// A Speaker as just named.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NamedSpeaker {
    pub speaker: TranscriptSpeaker,
    /// Who saved the Correction the name went into, if not the connected account (display name).
    pub previous_saved_by: Option<String>,
}
