//! A clip's Transcript review on Fireshare: review states of many clips, the Clip Context, the
//! Correction (save, revert), the Review state and the Speakers with their Persons. All routes
//! are `/api/clips/…` with the API token.

use std::time::Duration;

use reqwest::RequestBuilder;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::client::{Answer, Client, ServerMessage, share_url};
use super::{
    ClipContext, ClipReview, ClipReviewState, ClipStep, ClipTranscript, CorrectionBase, CorrectionMeta, CorrectionSave,
    Laughter, NamedSpeaker, Person, QueuedClip, ReviewState, ReviewStates, SavedCorrection, SpeakerList, SpeakerStatus,
    StepStatus, TranscriptSpeaker, TranscriptWord, is_video_id,
};
use steamreplay_core::error::{AppError, AppResult, ChangedBy};

/// The most video ids the batch review-state route takes in one request.
const REVIEW_BATCH: usize = 500;

/// How long a report of an open clip may take: opening the clip waits for the answer.
const REPORT_TIMEOUT: Duration = Duration::from_secs(5);

/// The `code` of Fireshare's refusal of a save that extends a Correction that is gone.
const CORRECTION_RESET: &str = "correction_reset";

/// The `code` of Fireshare's refusal of a save or revert based on an older state of the clip.
const CORRECTION_OUTDATED: &str = "correction_outdated";

/// The `code` of Fireshare's refusal of a save that starts a Correction on a transcript that was
/// replaced by a new transcription.
const TRANSCRIPT_OUTDATED: &str = "transcript_outdated";

/// Who has the current Correction, as an outdated refusal says it.
#[derive(Deserialize, Default)]
struct RawOutdated {
    saved_by: Option<RawMention>,
    saved_at: Option<String>,
    #[serde(default)]
    by_you: bool,
}

/// What a non-success answer of a clip's Transcript or review route means. Fireshare's own message
/// (missing edit rights, unknown clip, malformed save) goes to the UI as it is; the reset and the
/// outdated refusals are kinds of their own, and so are the ones of [`Answer::error`].
pub(super) fn clip_error(answer: &Answer) -> AppError {
    let reply = serde_json::from_str::<ServerMessage>(&answer.body).ok();
    let text = reply.as_ref().and_then(|m| m.error.clone().or_else(|| m.message.clone()));
    let status = answer.status.as_u16();
    let conflict = if status == 409 { reply.as_ref().and_then(|m| m.code.as_deref()) } else { None };
    match conflict {
        Some(CORRECTION_RESET) => {
            return AppError::CorrectionReset(text.unwrap_or_else(|| "The correction was reset.".into()));
        }
        Some(CORRECTION_OUTDATED) => {
            let theirs = serde_json::from_str::<RawOutdated>(&answer.body).unwrap_or_default();
            return AppError::CorrectionOutdated(ChangedBy {
                name: mention_name(theirs.saved_by),
                by_you: theirs.by_you,
                at: theirs.saved_at,
            });
        }
        Some(TRANSCRIPT_OUTDATED) => {
            return AppError::TranscriptOutdated(text.unwrap_or_else(|| "The clip was transcribed again.".into()));
        }
        _ => {}
    }
    let refused = |text: &str| AppError::Fireshare(answer.says(text));
    match (status, text) {
        (401 | 413, _) => answer.error(),
        (400..=499, Some(text)) => refused(&text),
        // A refusal with no message of Fireshare's: the account, not the server version, is the problem.
        (403, None) => refused("This Fireshare account may not edit this clip."),
        (404 | 405, None) => refused("This Fireshare has no transcript review. Update it to review transcripts here."),
        _ => answer.error(),
    }
}

/// Fireshare's body of a Correction save; a word's `logprob` only when it has one. `revisions`:
/// Fireshare keeps them, so the save states the one it was made on (`null`: there was no
/// Correction), and one that starts a Correction leaves out the names nobody changed. That one also states the
/// transcription its words are from, if Fireshare named it.
fn correction_body(save: &CorrectionSave, revisions: bool) -> serde_json::Value {
    let words: Vec<serde_json::Value> = save
        .words
        .iter()
        .map(|w| {
            let mut word = serde_json::json!({ "text": w.text, "start": w.start, "end": w.end, "speaker": w.speaker });
            if let Some(lp) = w.logprob {
                word["logprob"] = lp.into();
            }
            word
        })
        .collect();
    let mut persons = save.persons.clone();
    if revisions && save.extends.is_none() {
        persons.retain(|label, _| !save.untouched.contains(label));
    }
    let mut body = serde_json::json!({ "extends": save.extends, "words": words, "persons": persons });
    if revisions {
        body["revision"] = save.revision.into();
    }
    if let (None, Some(transcription)) = (&save.extends, &save.transcription) {
        body["transcription"] = transcription.id.clone().into();
    }
    body
}

/// Fireshare's compact account reference: the name to show.
#[derive(Deserialize)]
struct RawMention {
    username: Option<String>,
    display_name: Option<String>,
    name: Option<String>,
}

fn mention_name(m: Option<RawMention>) -> Option<String> {
    let m = m?;
    m.display_name.or(m.name).or(m.username).filter(|n| !n.trim().is_empty())
}

#[derive(Deserialize, Default)]
struct RawContext {
    #[serde(default)]
    clip: RawClip,
    #[serde(default)]
    transcript: RawTranscript,
    #[serde(default)]
    audio_cues: Vec<RawCue>,
    #[serde(default)]
    steps: std::collections::BTreeMap<String, RawStep>,
    #[serde(default)]
    review: RawReview,
}

#[derive(Deserialize, Default)]
struct RawClip {
    title: Option<String>,
    duration: Option<f64>,
}

/// `{}` for a clip with no Transcript.
#[derive(Deserialize, Default)]
struct RawTranscript {
    language: Option<String>,
    #[serde(default)]
    speakers: Vec<RawSpeaker>,
    words: Option<Vec<RawWord>>,
    /// `"tracks"`, or `null` for the Mix.
    made_from: Option<String>,
    correction: Option<RawCorrection>,
    /// Older Fireshares don't send it.
    transcription: Option<String>,
}

#[derive(Deserialize)]
struct RawSpeaker {
    label: String,
    name: Option<String>,
    person_id: Option<u32>,
    status: SpeakerStatus,
    score: Option<f64>,
    /// Older Fireshares don't send it.
    #[serde(default)]
    has_voice: bool,
}

impl From<RawSpeaker> for TranscriptSpeaker {
    fn from(s: RawSpeaker) -> Self {
        Self {
            label: s.label,
            name: s.name,
            person_id: s.person_id,
            status: s.status,
            score: s.score,
            has_voice: s.has_voice,
        }
    }
}

#[derive(Deserialize)]
struct RawSpeakerList {
    speakers: Vec<RawSpeaker>,
    #[serde(default)]
    persons: Vec<Person>,
}

#[derive(Deserialize)]
struct RawWord {
    text: String,
    start: f64,
    end: f64,
    speaker: String,
    logprob: Option<f64>,
    #[serde(default)]
    unsure: bool,
}

#[derive(Deserialize)]
struct RawCorrection {
    id: String,
    revision: Option<u32>,
    created_at: Option<String>,
    saved_by: Option<RawMention>,
    saved_at: Option<String>,
}

#[derive(Deserialize)]
struct RawCue {
    t: f64,
    end: Option<f64>,
    source: String,
    kind: String,
}

#[derive(Deserialize)]
struct RawStep {
    status: StepStatus,
}

#[derive(Deserialize, Default)]
struct RawReview {
    state: Option<ReviewState>,
    by: Option<RawMention>,
    at: Option<String>,
    #[serde(default)]
    automatic: bool,
    saved_by: Option<RawMention>,
    saved_at: Option<String>,
}

impl From<RawCorrection> for CorrectionMeta {
    fn from(c: RawCorrection) -> Self {
        Self {
            id: c.id,
            revision: c.revision,
            created_at: c.created_at,
            saved_by: mention_name(c.saved_by),
            saved_at: c.saved_at,
        }
    }
}

impl From<RawReview> for ClipReview {
    fn from(r: RawReview) -> Self {
        Self {
            state: r.state,
            by: mention_name(r.by),
            at: r.at,
            automatic: r.automatic,
            saved_by: mention_name(r.saved_by),
            saved_at: r.saved_at,
        }
    }
}

impl From<RawContext> for ClipContext {
    fn from(raw: RawContext) -> Self {
        let t = raw.transcript;
        let transcript = t.words.map(|words| ClipTranscript {
            language: t.language,
            speakers: t.speakers.into_iter().map(TranscriptSpeaker::from).collect(),
            words: words
                .into_iter()
                .map(|w| TranscriptWord {
                    text: w.text,
                    start: w.start,
                    end: w.end,
                    speaker: w.speaker,
                    logprob: w.logprob,
                    unsure: w.unsure,
                })
                .collect(),
            from_tracks: t.made_from.as_deref() == Some("tracks"),
            correction: t.correction.map(CorrectionMeta::from),
            transcription: t.transcription,
        });
        Self {
            title: raw.clip.title,
            duration: raw.clip.duration,
            transcript,
            // Scribe's laughter only: Gemini's cues are points, not spans, and not Scribe's.
            laughter: raw
                .audio_cues
                .into_iter()
                .filter(|c| c.source == "scribe" && c.kind == "laughter")
                .map(|c| Laughter { start: c.t, end: c.end.unwrap_or(c.t) })
                .collect(),
            steps: raw.steps.into_iter().map(|(name, s)| ClipStep { name, status: s.status }).collect(),
            review: raw.review.into(),
        }
    }
}

/// The answer to a Correction save.
#[derive(Deserialize)]
struct RawSaved {
    #[serde(flatten)]
    correction: RawCorrection,
    /// Left out when Fireshare kept none.
    #[serde(default)]
    kept_persons: std::collections::BTreeMap<String, u32>,
}

/// The answer to naming a Speaker.
#[derive(Deserialize)]
struct RawNamed {
    #[serde(flatten)]
    speaker: RawSpeaker,
    previous_saved_by: Option<RawMention>,
}

#[derive(Deserialize)]
struct ReviewStatesReply {
    /// Older Fireshares don't send it.
    #[serde(default)]
    token_queue: bool,
    clips: Vec<RawReviewState>,
}

#[derive(Deserialize)]
struct RawReviewState {
    video_id: String,
    scribe_status: Option<StepStatus>,
    review_state: Option<ReviewState>,
    has_correction: bool,
}

/// A clip as `/api/clips/awaiting-review` lists it.
#[derive(Deserialize)]
struct RawQueued {
    video_id: String,
    title: Option<String>,
    game: Option<String>,
    duration: Option<f64>,
    uploader: Option<RawMention>,
    own: bool,
    held_at: Option<String>,
    saved_at: Option<String>,
    #[serde(default)]
    reviewing: Vec<RawMention>,
}

/// The answer to a report of an open clip.
#[derive(Deserialize)]
struct ReviewingReply {
    reviewing: Vec<RawMention>,
}

/// One name for each account, also for one that has none to show.
fn mention_names(mentions: Vec<RawMention>) -> Vec<String> {
    mentions.into_iter().map(|m| mention_name(Some(m)).unwrap_or_else(|| "Someone".into())).collect()
}

impl RawQueued {
    fn on(self, base: &str) -> QueuedClip {
        QueuedClip {
            url: share_url(base, &format!("/w/{}", self.video_id)),
            video_id: self.video_id,
            title: self.title,
            uploader: mention_name(self.uploader),
            own: self.own,
            game: self.game,
            duration: self.duration,
            held_at: self.held_at,
            has_correction: self.saved_at.is_some(),
            reviewing: mention_names(self.reviewing),
        }
    }
}

impl Client {
    /// Scribe status, Review state and Correction flag of the clips with these ids that this token may
    /// review; ids the server doesn't know or the account may not review are left out. Without ids it still
    /// asks, for `token_queue`. Not `supported`: the server has no review route (404/405), so there is
    /// nothing to show and nothing wrong.
    pub async fn review_states(&self, video_ids: &[String]) -> AppResult<ReviewStates> {
        let mut out = ReviewStates { supported: true, token_queue: false, clips: Vec::new() };
        let batches: Vec<&[String]> =
            if video_ids.is_empty() { vec![&[]] } else { video_ids.chunks(REVIEW_BATCH).collect() };
        for batch in batches {
            let req = self
                .http
                .post(format!("{}/api/clips/review-states", self.base))
                .bearer_auth(&self.token)
                .json(&serde_json::json!({ "video_ids": batch }));
            let resp = self.send(req, &CancellationToken::new()).await?;
            if matches!(resp.status().as_u16(), 404 | 405) {
                return Ok(ReviewStates { supported: false, token_queue: false, clips: Vec::new() });
            }
            let reply: ReviewStatesReply = self.json(resp).await?;
            out.token_queue = reply.token_queue;
            out.clips.extend(reply.clips.into_iter().map(|c| ClipReviewState {
                video_id: c.video_id,
                scribe_status: c.scribe_status,
                review_state: c.review_state,
                has_correction: c.has_correction,
            }));
        }
        Ok(out)
    }

    /// Every clip awaiting review that this token's account may review, longest waiting first. Only for a
    /// server whose [`Client::review_states`] says `token_queue`: an older one answers 401, as for a bad token.
    pub async fn review_queue(&self) -> AppResult<Vec<QueuedClip>> {
        let resp = self.send(self.get("/api/clips/awaiting-review"), &CancellationToken::new()).await?;
        let clips: Vec<RawQueued> = self.json(resp).await?;
        Ok(clips.into_iter().map(|c| c.on(&self.base)).collect())
    }

    /// A request to the clip route `/api/clips/<video id><rest>`. Only a hex video id names a clip.
    pub(super) fn clip_request(
        &self,
        method: reqwest::Method,
        video_id: &str,
        rest: &str,
    ) -> AppResult<RequestBuilder> {
        if !is_video_id(video_id) {
            return Err(AppError::Fireshare(format!("`{video_id}` is no Fireshare video id").into()));
        }
        Ok(self.http.request(method, format!("{}/api/clips/{video_id}{rest}", self.base)).bearer_auth(&self.token))
    }

    /// Sends a clip-route request; the answer if it succeeded, else the matching error.
    async fn clip_send(&self, req: RequestBuilder) -> AppResult<Answer> {
        let answer = Answer::read(self.send(req, &CancellationToken::new()).await?).await?;
        if answer.status.is_success() { Ok(answer) } else { Err(clip_error(&answer)) }
    }

    async fn clip_json<T: serde::de::DeserializeOwned>(&self, req: RequestBuilder) -> AppResult<T> {
        self.clip_send(req).await?.json()
    }

    /// What the clip editor needs of a clip's Clip Context.
    pub async fn clip_context(&self, video_id: &str) -> AppResult<ClipContext> {
        let req = self.clip_request(reqwest::Method::GET, video_id, "/context")?;
        Ok(self.clip_json::<RawContext>(req).await?.into())
    }

    /// Whether Fireshare keeps a Correction's revision, which only the server can say before a
    /// Correction exists: `token_queue` came with the revisions, in 1.19.
    async fn keeps_revisions(&self) -> AppResult<bool> {
        Ok(self.review_states(&[]).await?.token_queue)
    }

    /// Saves the whole Correction: starts one (`extends: None`) or extends the one named. A save
    /// that extends a Correction that is gone is refused with [`AppError::CorrectionReset`], one
    /// made on an older state of the clip with [`AppError::CorrectionOutdated`], one that starts a
    /// Correction on an older transcription with [`AppError::TranscriptOutdated`].
    pub async fn save_correction(&self, video_id: &str, save: &CorrectionSave) -> AppResult<SavedCorrection> {
        let req = self.clip_request(reqwest::Method::PUT, video_id, "/correction")?;
        let revisions = match save.extends {
            Some(_) => save.revision.is_some(),
            None => self.keeps_revisions().await?,
        };
        let saved = self.clip_json::<RawSaved>(req.json(&correction_body(save, revisions))).await?;
        Ok(SavedCorrection { correction: saved.correction.into(), kept_persons: saved.kept_persons })
    }

    /// Revert to Scribe: deletes the clip's Correction (and its reviewed mark). With `base`, the Correction
    /// that was loaded, it is refused as outdated if the clip was changed since.
    pub async fn revert_correction(&self, video_id: &str, base: Option<&CorrectionBase>) -> AppResult<()> {
        let mut rest = String::from("/correction");
        if let Some(CorrectionBase { id, revision }) = base {
            if !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err(AppError::Fireshare(format!("`{id}` is no Correction id").into()));
            }
            rest = format!("{rest}?extends={id}&revision={revision}");
        }
        self.clip_send(self.clip_request(reqwest::Method::DELETE, video_id, &rest)?).await.map(|_| ())
    }

    /// Marks the clip reviewed, or removes the mark; the clip's new review section.
    pub async fn set_reviewed(&self, video_id: &str, reviewed: bool) -> AppResult<ClipReview> {
        let method = if reviewed { reqwest::Method::PUT } else { reqwest::Method::DELETE };
        let req = self.clip_request(method, video_id, "/reviewed")?;
        Ok(self.clip_json::<RawReview>(req).await?.into())
    }

    /// Reports that this account has the clip open, which counts for 2 minutes; the names of the others who
    /// have it open now. With `only_if_free`, nothing is reported if there are any. Only for a server whose
    /// [`Client::review_states`] says `token_queue`, as is [`Client::leave_reviewing`].
    pub async fn report_reviewing(&self, video_id: &str, only_if_free: bool) -> AppResult<Vec<String>> {
        let req = self
            .clip_request(reqwest::Method::PUT, video_id, "/reviewing")?
            .timeout(REPORT_TIMEOUT)
            .json(&serde_json::json!({ "only_if_free": only_if_free }));
        Ok(mention_names(self.clip_json::<ReviewingReply>(req).await?.reviewing))
    }

    /// Withdraws this account's report, if there is one, also one made on another PC.
    pub async fn leave_reviewing(&self, video_id: &str) -> AppResult<()> {
        let req = self.clip_request(reqwest::Method::DELETE, video_id, "/reviewing")?.timeout(REPORT_TIMEOUT);
        self.clip_send(req).await.map(|_| ())
    }

    /// The clip's Speakers as Fireshare names them now, and every Person to pick from.
    pub async fn speakers(&self, video_id: &str) -> AppResult<SpeakerList> {
        let raw =
            self.clip_json::<RawSpeakerList>(self.clip_request(reqwest::Method::GET, video_id, "/speakers")?).await?;
        Ok(SpeakerList {
            speakers: raw.speakers.into_iter().map(TranscriptSpeaker::from).collect(),
            persons: raw.persons,
        })
    }

    /// Names Speaker `label` as Person `person_id` (`None`: anonymous); the Speaker as named now.
    /// On a clip with a Correction, Fireshare stores the name in the Correction, and says whose it
    /// was.
    pub async fn set_speaker_person(
        &self,
        video_id: &str,
        label: &str,
        person_id: Option<u32>,
    ) -> AppResult<NamedSpeaker> {
        if label.is_empty() || !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(AppError::Fireshare(format!("`{label}` is no Speaker label").into()));
        }
        let req = self
            .clip_request(reqwest::Method::PUT, video_id, &format!("/speakers/{label}"))?
            .json(&serde_json::json!({ "person_id": person_id }));
        let named = self.clip_json::<RawNamed>(req).await?;
        Ok(NamedSpeaker { speaker: named.speaker.into(), previous_saved_by: mention_name(named.previous_saved_by) })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::test_server::{HOLD, message, mock, test_client};
    use super::super::{CorrectionWord, LoadedTranscription};
    use super::*;

    #[tokio::test]
    async fn reads_review_states() {
        let (base, seen) = mock(vec![(
            200,
            r#"{"clips":[
                {"video_id":"aa","scribe_status":"running","review_state":null,"has_correction":false},
                {"video_id":"bb","scribe_status":"done","review_state":"awaiting_review","has_correction":true},
                {"video_id":"cc","scribe_status":"failed","review_state":null,"has_correction":false},
                {"video_id":"dd","scribe_status":null,"review_state":"skipped","has_correction":false}]}"#,
        )])
        .await;
        let ids: Vec<String> = ["aa", "bb", "cc", "dd", "gone"].map(String::from).to_vec();
        let states = test_client(&base).review_states(&ids).await.unwrap();
        assert!(states.supported);
        assert!(!states.token_queue, "an older Fireshare doesn't say so");
        assert_eq!(
            states.clips,
            vec![
                ClipReviewState {
                    video_id: "aa".into(),
                    scribe_status: Some(StepStatus::Running),
                    review_state: None,
                    has_correction: false
                },
                ClipReviewState {
                    video_id: "bb".into(),
                    scribe_status: Some(StepStatus::Done),
                    review_state: Some(ReviewState::AwaitingReview),
                    has_correction: true
                },
                ClipReviewState {
                    video_id: "cc".into(),
                    scribe_status: Some(StepStatus::Failed),
                    review_state: None,
                    has_correction: false
                },
                ClipReviewState {
                    video_id: "dd".into(),
                    scribe_status: None,
                    review_state: Some(ReviewState::Skipped),
                    has_correction: false
                },
            ]
        );
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        let (line, body) = seen[0].split_once('\n').unwrap();
        assert!(line.starts_with("POST /api/clips/review-states "), "{line}");
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body, serde_json::json!({"video_ids": ["aa", "bb", "cc", "dd", "gone"]}));
    }

    #[tokio::test]
    async fn without_ids_the_server_still_says_whether_a_token_reads_the_queue() {
        let (base, seen) = mock(vec![(200, r#"{"token_queue": true, "clips": []}"#)]).await;
        let states = test_client(&base).review_states(&[]).await.unwrap();
        assert_eq!(states, ReviewStates { supported: true, token_queue: true, clips: vec![] });
        let (line, body) = request(&seen, 0);
        assert!(line.starts_with("POST /api/clips/review-states "), "{line}");
        assert_eq!(body, r#"{"video_ids":[]}"#);
    }

    #[tokio::test]
    async fn reads_the_queue() {
        let (base, seen) = mock(vec![(
            200,
            r#"[{"video_id": "aa", "title": "Clutch", "game": "Deadlock", "duration": 31.5, "own": false,
                 "uploader": {"username": "tim", "display_name": "Tim", "name": null, "avatar_url": null},
                 "held_at": "2026-12-01T10:00:00.123456+00:00", "saved_by": {"username": "nico"},
                 "saved_at": "2026-12-01T11:00:00+00:00",
                 "reviewing": [{"username": "ana", "display_name": "Ana", "name": "ana", "avatar_url": null},
                               {"username": "ben", "display_name": null, "name": null, "avatar_url": null}]},
                {"video_id": "bb", "title": null, "game": null, "duration": null, "own": true, "uploader": null,
                 "held_at": "2026-12-02T10:00:00+00:00", "saved_by": null, "saved_at": null, "reviewing": []}]"#,
        )])
        .await;
        let queue = test_client(&base).review_queue().await.unwrap();
        assert!(request(&seen, 0).0.starts_with("GET /api/clips/awaiting-review "));
        assert_eq!(
            queue,
            vec![
                QueuedClip {
                    video_id: "aa".into(),
                    url: format!("{base}/w/aa"),
                    title: Some("Clutch".into()),
                    uploader: Some("Tim".into()),
                    own: false,
                    game: Some("Deadlock".into()),
                    duration: Some(31.5),
                    held_at: Some("2026-12-01T10:00:00.123456+00:00".into()),
                    has_correction: true,
                    reviewing: vec!["Ana".into(), "ben".into()],
                },
                QueuedClip {
                    video_id: "bb".into(),
                    url: format!("{base}/w/bb"),
                    title: None,
                    uploader: None,
                    own: true,
                    game: None,
                    duration: None,
                    held_at: Some("2026-12-02T10:00:00+00:00".into()),
                    has_correction: false,
                    reviewing: vec![],
                },
            ]
        );
    }

    #[tokio::test]
    async fn a_queue_that_cannot_be_read_is_an_error() {
        let (base, _) = mock(vec![(401, r#"{"error":"Invalid API token."}"#), (502, "<html>Bad Gateway</html>")]).await;
        let client = test_client(&base);
        assert!(matches!(client.review_queue().await.unwrap_err(), AppError::TokenRejected(_)));
        assert!(matches!(client.review_queue().await.unwrap_err(), AppError::ServerError(_)));
    }

    #[tokio::test]
    async fn reports_a_clip_as_open_and_names_the_others() {
        let (base, seen) = mock(vec![
            (200, r#"{"reported": false, "reviewing": [{"username": "tim", "display_name": "Tim", "name": null, "avatar_url": null}]}"#),
            (200, r#"{"reported": true, "reviewing": []}"#),
            (204, ""),
        ])
        .await;
        let client = test_client(&base);
        assert_eq!(client.report_reviewing("ab12", true).await.unwrap(), ["Tim"]);
        assert_eq!(client.report_reviewing("ab12", false).await.unwrap(), [""; 0]);
        client.leave_reviewing("ab12").await.unwrap();
        let (line, body) = request(&seen, 0);
        assert!(line.starts_with("PUT /api/clips/ab12/reviewing "), "{line}");
        assert_eq!(body, r#"{"only_if_free":true}"#);
        assert_eq!(request(&seen, 1).1, r#"{"only_if_free":false}"#);
        assert!(request(&seen, 2).0.starts_with("DELETE /api/clips/ab12/reviewing "));
    }

    /// Opening a clip waits for the answer.
    #[tokio::test]
    async fn a_report_without_an_answer_is_given_up_soon() {
        let (base, _) = mock(vec![(HOLD, "")]).await;
        let started = std::time::Instant::now();
        let e = test_client(&base).report_reviewing("ab12", true).await.unwrap_err();
        assert!(matches!(e, AppError::Unreachable(_)));
        assert!(started.elapsed() < std::time::Duration::from_secs(8));
    }

    #[tokio::test]
    async fn asks_for_at_most_500_ids_at_a_time() {
        let (base, seen) = mock(vec![
            (200, r#"{"clips":[{"video_id":"i0","scribe_status":"done","review_state":"reviewed","has_correction":false}]}"#),
            (200, r#"{"clips":[{"video_id":"i500","scribe_status":"done","review_state":"reviewed","has_correction":false}]}"#),
        ])
        .await;
        let ids: Vec<String> = (0..501).map(|i| format!("i{i}")).collect();
        let states = test_client(&base).review_states(&ids).await.unwrap().clips;
        assert_eq!(states.iter().map(|s| s.video_id.as_str()).collect::<Vec<_>>(), ["i0", "i500"]);
        let seen = seen.lock().unwrap();
        let count = |req: &str| {
            serde_json::from_str::<serde_json::Value>(req.split_once('\n').unwrap().1).unwrap()["video_ids"]
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!((count(&seen[0]), count(&seen[1])), (500, 1));
    }

    #[tokio::test]
    async fn a_server_without_the_route_has_no_review_support() {
        for status in [404, 405] {
            let (base, seen) = mock(vec![(status, "<html>Not Found</html>")]).await;
            let ids = vec!["aa".to_owned()];
            let states = test_client(&base).review_states(&ids).await.unwrap();
            assert_eq!(states, ReviewStates { supported: false, token_queue: false, clips: vec![] }, "{status}");
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
    }

    #[tokio::test]
    async fn review_states_name_the_api_token_on_401() {
        let (base, _) = mock(vec![(401, r#"{"error":"Invalid API token."}"#)]).await;
        let e = test_client(&base).review_states(&["aa".to_owned()]).await.unwrap_err();
        assert!(message(e).contains("API token"));
    }

    const CONTEXT: &str = r#"{
        "clip": {"id": "ab12", "title": "Shots hit 69", "duration": 31.5, "game": "Deadlock"},
        "transcript": {
            "language": "de",
            "speakers": [
                {"label": "speaker_0", "name": "Ana", "person_id": 3, "status": "confirmed", "score": null, "has_voice": true},
                {"label": "speaker_1", "name": "Ben", "person_id": 4, "status": "suggested", "score": 0.79, "has_voice": true},
                {"label": "speaker_2", "name": null, "person_id": null, "status": "anonymous", "score": null}
            ],
            "turns": [{"speaker": "speaker_0", "start": 0.0, "end": 1.0}],
            "words": [
                {"text": "hello", "start": 0.0, "end": 0.5, "speaker": "speaker_0", "logprob": -0.1},
                {"text": "wrld", "start": 0.6, "end": 1.0, "speaker": "speaker_0", "logprob": -2.0, "unsure": true},
                {"text": "hi", "start": 3.0, "end": 3.4, "speaker": "speaker_1"}
            ],
            "correction": {"id": "c1", "revision": 3, "created_at": "2026-12-01T10:00:00Z",
                           "saved_by": {"username": "nico", "display_name": "Nico", "name": null, "avatar_url": null},
                           "saved_at": "2026-12-01T10:05:00Z"}
        },
        "visual": {},
        "audio_cues": [
            {"t": 1.0, "source": "ebur128", "kind": "loudness_jump", "direction": "up", "delta_lu": 9},
            {"t": 4.0, "end": 5.5, "source": "scribe", "kind": "laughter"},
            {"t": 6.0, "source": "gemini", "kind": "laughter", "desc": "giggle"}
        ],
        "steps": {
            "scribe": {"status": "done", "stale": false, "error": null},
            "gemini": {"status": "pending", "stale": false, "error": null}
        },
        "review": {"state": "awaiting_review", "by": null, "at": "2026-12-01T09:00:00Z", "automatic": true,
                   "saved_by": {"username": "nico", "display_name": null, "name": "Nico J"}, "saved_at": "2026-12-01T10:05:00Z"},
        "hints": {},
        "used_in": []
    }"#;

    fn request(seen: &Arc<Mutex<Vec<String>>>, i: usize) -> (String, String) {
        let seen = seen.lock().unwrap();
        let (line, body) = seen[i].split_once('\n').unwrap();
        (line.to_owned(), body.to_owned())
    }

    #[tokio::test]
    async fn reads_a_clip_context() {
        let (base, seen) = mock(vec![(200, CONTEXT)]).await;
        let ctx = test_client(&base).clip_context("ab12").await.unwrap();
        assert!(request(&seen, 0).0.starts_with("GET /api/clips/ab12/context "));
        assert_eq!(ctx.title.as_deref(), Some("Shots hit 69"));
        assert_eq!(ctx.duration, Some(31.5));
        let t = ctx.transcript.expect("a transcript");
        assert_eq!(t.language.as_deref(), Some("de"));
        assert_eq!(
            t.speakers,
            vec![
                TranscriptSpeaker {
                    label: "speaker_0".into(),
                    name: Some("Ana".into()),
                    person_id: Some(3),
                    status: SpeakerStatus::Confirmed,
                    score: None,
                    has_voice: true
                },
                TranscriptSpeaker {
                    label: "speaker_1".into(),
                    name: Some("Ben".into()),
                    person_id: Some(4),
                    status: SpeakerStatus::Suggested,
                    score: Some(0.79),
                    has_voice: true
                },
                // An older Fireshare sends no `has_voice`: no voice.
                TranscriptSpeaker {
                    label: "speaker_2".into(),
                    name: None,
                    person_id: None,
                    status: SpeakerStatus::Anonymous,
                    score: None,
                    has_voice: false
                },
            ]
        );
        assert_eq!(
            t.words,
            vec![
                TranscriptWord {
                    text: "hello".into(),
                    start: 0.0,
                    end: 0.5,
                    speaker: "speaker_0".into(),
                    logprob: Some(-0.1),
                    unsure: false
                },
                TranscriptWord {
                    text: "wrld".into(),
                    start: 0.6,
                    end: 1.0,
                    speaker: "speaker_0".into(),
                    logprob: Some(-2.0),
                    unsure: true
                },
                TranscriptWord {
                    text: "hi".into(),
                    start: 3.0,
                    end: 3.4,
                    speaker: "speaker_1".into(),
                    logprob: None,
                    unsure: false
                },
            ]
        );
        assert_eq!(
            t.correction,
            Some(CorrectionMeta {
                id: "c1".into(),
                revision: Some(3),
                created_at: Some("2026-12-01T10:00:00Z".into()),
                saved_by: Some("Nico".into()),
                saved_at: Some("2026-12-01T10:05:00Z".into()),
            })
        );
        // Only Scribe's laughter; Gemini's cues and loudness jumps are no laughter on the lane.
        assert_eq!(ctx.laughter, vec![Laughter { start: 4.0, end: 5.5 }]);
        assert_eq!(
            ctx.steps,
            vec![
                ClipStep { name: "gemini".into(), status: StepStatus::Pending },
                ClipStep { name: "scribe".into(), status: StepStatus::Done },
            ]
        );
        assert_eq!(
            ctx.review,
            ClipReview {
                state: Some(ReviewState::AwaitingReview),
                by: None,
                at: Some("2026-12-01T09:00:00Z".into()),
                automatic: true,
                saved_by: Some("Nico J".into()),
                saved_at: Some("2026-12-01T10:05:00Z".into()),
            }
        );
    }

    #[tokio::test]
    async fn a_transcript_says_whether_it_was_made_from_the_tracks() {
        let answers = [
            (200, r#"{"transcript": {"language": "de", "speakers": [], "words": [], "made_from": "tracks"}}"#),
            (200, r#"{"transcript": {"language": "de", "speakers": [], "words": [], "made_from": null}}"#),
            (200, r#"{"transcript": {"language": "de", "speakers": [], "words": []}}"#),
        ];
        let (base, _) = mock(answers.to_vec()).await;
        let client = test_client(&base);
        for expected in [true, false, false] {
            let ctx = client.clip_context("ab12").await.unwrap();
            assert_eq!(ctx.transcript.unwrap().from_tracks, expected);
        }
    }

    #[tokio::test]
    async fn a_clip_without_a_transcript_has_none() {
        let (base, _) = mock(vec![(
            200,
            r#"{"clip": {"title": null, "duration": null}, "transcript": {}, "audio_cues": [], "steps": {},
                "review": {"state": null, "by": null, "at": null, "automatic": false, "saved_by": null, "saved_at": null}}"#,
        )])
        .await;
        let ctx = test_client(&base).clip_context("ab12").await.unwrap();
        assert_eq!(ctx.transcript, None);
        assert_eq!(ctx.review.state, None);
        assert!(ctx.laughter.is_empty() && ctx.steps.is_empty());
    }

    fn save_body(extends: Option<&str>) -> CorrectionSave {
        CorrectionSave {
            extends: extends.map(String::from),
            revision: None,
            transcription: None,
            untouched: Vec::new(),
            words: vec![
                CorrectionWord {
                    text: "hello".into(),
                    start: 0.0,
                    end: 0.5,
                    speaker: "speaker_0".into(),
                    logprob: Some(-0.1),
                },
                CorrectionWord {
                    text: "world".into(),
                    start: 0.6,
                    end: 1.0,
                    speaker: "speaker_0".into(),
                    logprob: None,
                },
            ],
            persons: [("speaker_0".to_owned(), Some(3)), ("speaker_2".to_owned(), None)].into(),
        }
    }

    const NO_REVISIONS: &str = r#"{"clips": []}"#;
    const REVISIONS: &str = r#"{"token_queue": true, "clips": []}"#;

    fn body_of(seen: &Arc<Mutex<Vec<String>>>, i: usize) -> serde_json::Value {
        serde_json::from_str(&request(seen, i).1).unwrap()
    }

    #[tokio::test]
    async fn saves_a_whole_correction_to_a_fireshare_without_revisions() {
        let meta = r#"{"id": "c9", "created_at": "2026-12-01T10:00:00Z", "saved_by": {"username": "nico"}, "saved_at": "2026-12-01T10:00:00Z"}"#;
        let (base, seen) = mock(vec![(200, NO_REVISIONS), (201, meta), (200, meta)]).await;
        let client = test_client(&base);
        let mut save = save_body(None);
        save.untouched = vec!["speaker_0".into()];
        let first = client.save_correction("ab12", &save).await.unwrap();
        assert_eq!(
            first,
            SavedCorrection {
                correction: CorrectionMeta {
                    id: "c9".into(),
                    revision: None,
                    created_at: Some("2026-12-01T10:00:00Z".into()),
                    saved_by: Some("nico".into()),
                    saved_at: Some("2026-12-01T10:00:00Z".into()),
                },
                kept_persons: Default::default(),
            }
        );
        client.save_correction("ab12", &save_body(Some("c9"))).await.unwrap();
        // Asked only what a save that starts a Correction has to know.
        assert!(request(&seen, 0).0.starts_with("POST /api/clips/review-states "));
        assert_eq!(body_of(&seen, 0), serde_json::json!({ "video_ids": [] }));
        let (line, _) = request(&seen, 1);
        assert!(line.starts_with("PUT /api/clips/ab12/correction "), "{line}");
        assert_eq!(
            body_of(&seen, 1),
            serde_json::json!({
                "extends": null,
                "words": [
                    {"text": "hello", "start": 0.0, "end": 0.5, "speaker": "speaker_0", "logprob": -0.1},
                    {"text": "world", "start": 0.6, "end": 1.0, "speaker": "speaker_0"}
                ],
                "persons": {"speaker_0": 3, "speaker_2": null}
            })
        );
        assert_eq!(body_of(&seen, 2)["extends"], "c9");
        assert_eq!(body_of(&seen, 2).get("revision"), None);
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    /// A Fireshare before the review routes has no batch route either.
    #[tokio::test]
    async fn a_fireshare_without_the_batch_route_keeps_no_revisions() {
        let (base, seen) = mock(vec![(404, ""), (201, r#"{"id": "c9"}"#)]).await;
        test_client(&base).save_correction("ab12", &save_body(None)).await.unwrap();
        assert_eq!(body_of(&seen, 1).get("revision"), None);
    }

    #[tokio::test]
    async fn a_save_states_the_revision_it_was_made_on() {
        let (base, seen) = mock(vec![(200, r#"{"id": "c9", "revision": 5}"#)]).await;
        let save = CorrectionSave { revision: Some(4), ..save_body(Some("c9")) };
        let saved = test_client(&base).save_correction("ab12", &save).await.unwrap();
        assert_eq!(saved.correction.revision, Some(5));
        assert_eq!(body_of(&seen, 0)["extends"], "c9");
        assert_eq!(body_of(&seen, 0)["revision"], 4);
    }

    #[tokio::test]
    async fn a_start_states_that_there_is_no_correction_and_leaves_untouched_names_to_fireshare() {
        let (base, seen) =
            mock(vec![(200, REVISIONS), (201, r#"{"id": "c9", "revision": 1, "kept_persons": {"speaker_0": 4}}"#)])
                .await;
        let mut save = save_body(None);
        save.untouched = vec!["speaker_0".into()];
        let saved = test_client(&base).save_correction("ab12", &save).await.unwrap();
        assert_eq!(saved.kept_persons, [("speaker_0".to_owned(), 4)].into());
        let body = body_of(&seen, 1);
        assert_eq!(body.get("revision"), Some(&serde_json::Value::Null));
        assert_eq!(body["persons"], serde_json::json!({ "speaker_2": null }));
    }

    #[tokio::test]
    async fn a_start_states_the_transcription_it_was_made_on_as_it_was_loaded() {
        let stored = (201, r#"{"id": "c9", "revision": 1}"#);
        let (base, seen) = mock(vec![
            (200, REVISIONS),
            stored,
            (200, REVISIONS),
            stored,
            (200, REVISIONS),
            stored,
            (200, r#"{"id": "c9", "revision": 2}"#),
        ])
        .await;
        let client = test_client(&base);
        let with = |id: Option<&str>| CorrectionSave {
            transcription: Some(LoadedTranscription { id: id.map(String::from) }),
            ..save_body(None)
        };
        let extending = CorrectionSave { extends: Some("c9".into()), revision: Some(1), ..with(Some("9f2c")) };
        for save in [with(Some("9f2c")), with(None), save_body(None), extending] {
            client.save_correction("ab12", &save).await.unwrap();
        }
        assert_eq!(body_of(&seen, 1)["transcription"], "9f2c");
        assert_eq!(body_of(&seen, 3).get("transcription"), Some(&serde_json::Value::Null));
        assert_eq!(body_of(&seen, 5).get("transcription"), None);
        assert_eq!(body_of(&seen, 6).get("transcription"), None, "it extends a Correction");
    }

    #[tokio::test]
    async fn reads_which_transcription_the_words_are() {
        let named = r#"{"transcript": {"words": [], "transcription": "9f2c", "correction": null}}"#;
        let (base, _) = mock(vec![(200, named), (200, CONTEXT)]).await;
        let client = test_client(&base);
        let mut read = Vec::new();
        for _ in 0..2 {
            read.push(client.clip_context("ab12").await.unwrap().transcript.unwrap().transcription);
        }
        assert_eq!(read, [Some("9f2c".to_owned()), None], "an older Fireshare names none");
    }

    #[tokio::test]
    async fn a_start_on_an_older_transcription_is_its_own_error_kind() {
        let refusal = r#"{"error": "The clip was transcribed again since this version was loaded.", "code": "transcript_outdated"}"#;
        let (base, _) = mock(vec![(200, REVISIONS), (409, refusal)]).await;
        let e = test_client(&base).save_correction("ab12", &save_body(None)).await.unwrap_err();
        assert!(matches!(&e, AppError::TranscriptOutdated(_)), "{e:?}");
        assert_eq!(serde_json::to_value(&e).unwrap()["kind"], "transcriptOutdated");
    }

    #[tokio::test]
    async fn an_outdated_save_or_revert_says_who_changed_the_clip() {
        let refusal = r#"{"error": "The correction was changed since this version was loaded.",
            "code": "correction_outdated", "by_you": false, "id": "c9", "revision": 6,
            "created_at": "2026-12-01T10:00:00Z", "saved_by": {"username": "tim", "display_name": "Tim"},
            "saved_at": "2026-12-01T11:00:00Z"}"#;
        let yours = r#"{"error": "Changed.", "code": "correction_outdated", "by_you": true,
            "id": null, "revision": null, "saved_by": null, "saved_at": null}"#;
        let (base, _) = mock(vec![(409, refusal), (409, yours)]).await;
        let client = test_client(&base);
        let save = CorrectionSave { revision: Some(4), ..save_body(Some("c9")) };
        let e = client.save_correction("ab12", &save).await.unwrap_err();
        let tim = ChangedBy { name: Some("Tim".into()), by_you: false, at: Some("2026-12-01T11:00:00Z".into()) };
        assert!(matches!(&e, AppError::CorrectionOutdated(c) if *c == tim), "{e:?}");
        let e =
            client.revert_correction("ab12", Some(&CorrectionBase { id: "c9".into(), revision: 4 })).await.unwrap_err();
        let you = ChangedBy { name: None, by_you: true, at: None };
        assert!(matches!(&e, AppError::CorrectionOutdated(c) if *c == you), "{e:?}");
    }

    #[tokio::test]
    async fn a_save_on_a_reset_correction_is_its_own_error_kind() {
        let (base, _) =
            mock(vec![(409, r#"{"error": "The correction was reset.", "code": "correction_reset"}"#)]).await;
        let e = test_client(&base).save_correction("ab12", &save_body(Some("c1"))).await.unwrap_err();
        assert!(matches!(&e, AppError::CorrectionReset(m) if m == "The correction was reset."), "{e:?}");
    }

    #[tokio::test]
    async fn a_failing_and_an_unreachable_server_are_their_own_error_kinds() {
        // Status 0: the connection is closed without an answer.
        let (base, _) = mock(vec![(502, "Bad gateway"), (503, r#"{"error": "Busy."}"#), (0, "")]).await;
        let client = test_client(&base);
        for e in [
            client.save_correction("ab12", &save_body(Some("c1"))).await.unwrap_err(),
            client.set_speaker_person("ab12", "speaker_0", Some(3)).await.unwrap_err(),
        ] {
            assert!(matches!(&e, AppError::ServerError(_)), "{e:?}");
        }
        let e = client.save_correction("ab12", &save_body(Some("c1"))).await.unwrap_err();
        assert!(matches!(&e, AppError::Unreachable(_)), "{e:?}");
    }

    #[tokio::test]
    async fn passes_on_fireshares_refusal_for_missing_edit_rights() {
        let refusal = r#"{"error": "You can only edit your own uploads."}"#;
        let (base, _) = mock(vec![(403, refusal), (403, refusal), (403, refusal), (403, refusal)]).await;
        let client = test_client(&base);
        let errors = [
            client.clip_context("ab12").await.unwrap_err(),
            client.save_correction("ab12", &save_body(Some("c1"))).await.unwrap_err(),
            client.revert_correction("ab12", None).await.unwrap_err(),
            client.set_reviewed("ab12", true).await.unwrap_err(),
        ];
        for e in errors {
            assert_eq!(message(e), "You can only edit your own uploads.");
        }
    }

    #[tokio::test]
    async fn a_bodyless_403_on_a_clip_route_means_missing_edit_rights() {
        let (base, _) = mock(vec![(403, ""), (403, "<html>Forbidden</html>")]).await;
        let client = test_client(&base);
        for e in [client.clip_context("ab12").await.unwrap_err(), client.set_reviewed("ab12", true).await.unwrap_err()]
        {
            let m = message(e);
            assert!(m.contains("may not edit this clip"), "{m}");
            assert!(!m.contains("upload"), "{m}");
        }
    }

    #[tokio::test]
    async fn names_a_clip_fireshare_does_not_have() {
        let (base, _) = mock(vec![(404, r#"{"error": "Clip not found."}"#)]).await;
        assert_eq!(message(test_client(&base).clip_context("ab12").await.unwrap_err()), "Clip not found.");
    }

    #[tokio::test]
    async fn clip_calls_name_the_api_token_on_401() {
        let (base, _) = mock(vec![(401, r#"{"error": "Invalid API token."}"#)]).await;
        assert!(message(test_client(&base).set_reviewed("ab12", false).await.unwrap_err()).contains("API token"));
    }

    #[tokio::test]
    async fn reverts_to_scribe() {
        let (base, seen) = mock(vec![(204, ""), (204, "")]).await;
        let client = test_client(&base);
        client.revert_correction("ab12", Some(&CorrectionBase { id: "c9".into(), revision: 4 })).await.unwrap();
        client.revert_correction("ab12", None).await.unwrap();
        let line = request(&seen, 0).0;
        assert!(line.starts_with("DELETE /api/clips/ab12/correction?extends=c9&revision=4 "), "{line}");
        let line = request(&seen, 1).0;
        assert!(line.starts_with("DELETE /api/clips/ab12/correction "), "no revision known: {line}");
    }

    #[tokio::test]
    async fn marks_and_unmarks_reviewed() {
        let (base, seen) = mock(vec![
            (
                200,
                r#"{"state": "reviewed", "by": {"username": "nico", "display_name": "Nico"}, "at": "2026-12-02T08:00:00Z",
                    "automatic": false, "saved_by": null, "saved_at": null}"#,
            ),
            (
                200,
                r#"{"state": "awaiting_review", "by": {"username": "nico"}, "at": "2026-12-02T08:01:00Z",
                    "automatic": false, "saved_by": null, "saved_at": null}"#,
            ),
        ])
        .await;
        let client = test_client(&base);
        let marked = client.set_reviewed("ab12", true).await.unwrap();
        assert_eq!(
            marked,
            ClipReview {
                state: Some(ReviewState::Reviewed),
                by: Some("Nico".into()),
                at: Some("2026-12-02T08:00:00Z".into()),
                automatic: false,
                saved_by: None,
                saved_at: None,
            }
        );
        assert_eq!(client.set_reviewed("ab12", false).await.unwrap().state, Some(ReviewState::AwaitingReview));
        assert!(request(&seen, 0).0.starts_with("PUT /api/clips/ab12/reviewed "));
        assert!(request(&seen, 1).0.starts_with("DELETE /api/clips/ab12/reviewed "));
    }

    #[tokio::test]
    async fn reads_the_speakers_and_persons() {
        let (base, seen) = mock(vec![(
            200,
            r#"{"speakers": [
                    {"label": "speaker_0", "name": "Ana", "person_id": 3, "status": "confirmed", "score": null, "has_voice": true},
                    {"label": "speaker_2", "name": null, "person_id": null, "status": "anonymous", "score": null, "has_voice": false}
                ],
                "persons": [{"id": 3, "name": "Ana"}, {"id": 4, "name": "Ben"}]}"#,
        )])
        .await;
        let list = test_client(&base).speakers("ab12").await.unwrap();
        assert!(request(&seen, 0).0.starts_with("GET /api/clips/ab12/speakers "));
        assert_eq!(list.persons, vec![Person { id: 3, name: "Ana".into() }, Person { id: 4, name: "Ben".into() }]);
        assert_eq!(
            list.speakers,
            vec![
                TranscriptSpeaker {
                    label: "speaker_0".into(),
                    name: Some("Ana".into()),
                    person_id: Some(3),
                    status: SpeakerStatus::Confirmed,
                    score: None,
                    has_voice: true
                },
                TranscriptSpeaker {
                    label: "speaker_2".into(),
                    name: None,
                    person_id: None,
                    status: SpeakerStatus::Anonymous,
                    score: None,
                    has_voice: false
                },
            ]
        );
    }

    #[tokio::test]
    async fn names_a_speaker_or_makes_it_anonymous() {
        let (base, seen) = mock(vec![
            (
                200,
                r#"{"label": "speaker_1", "name": "Ben", "person_id": 4, "status": "confirmed", "score": null, "has_voice": true}"#,
            ),
            (
                200,
                r#"{"label": "speaker_1", "name": "Ben", "person_id": 4, "status": "suggested", "score": 0.8, "has_voice": true}"#,
            ),
        ])
        .await;
        let client = test_client(&base);
        let named = client.set_speaker_person("ab12", "speaker_1", Some(4)).await.unwrap();
        assert_eq!(named.previous_saved_by, None);
        let view = named.speaker;
        assert_eq!(
            (view.status, view.person_id, view.name.as_deref()),
            (SpeakerStatus::Confirmed, Some(4), Some("Ben"))
        );
        let (line, body) = request(&seen, 0);
        assert!(line.starts_with("PUT /api/clips/ab12/speakers/speaker_1 "), "{line}");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "person_id": 4 }));

        let view = client.set_speaker_person("ab12", "speaker_1", None).await.unwrap().speaker;
        assert_eq!(view.status, SpeakerStatus::Suggested);
        let body = request(&seen, 1).1;
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "person_id": null }));
    }

    #[tokio::test]
    async fn a_name_says_whose_correction_it_went_into() {
        let (base, _) = mock(vec![(
            200,
            r#"{"label": "speaker_1", "name": "Ben", "person_id": 4, "status": "confirmed", "score": null, "has_voice": true,
                "correction": {"id": "c9", "revision": 7}, "previous_saved_by": {"username": "tim"}}"#,
        )])
        .await;
        let named = test_client(&base).set_speaker_person("ab12", "speaker_1", Some(4)).await.unwrap();
        assert_eq!(named.previous_saved_by.as_deref(), Some("tim"));
    }

    #[tokio::test]
    async fn passes_on_fireshares_refusal_to_name_a_speaker() {
        let (base, _) = mock(vec![
            (404, r#"{"error": "Person not found."}"#),
            (403, r#"{"error": "You can only edit your own uploads."}"#),
        ])
        .await;
        let client = test_client(&base);
        assert_eq!(
            message(client.set_speaker_person("ab12", "speaker_0", Some(99)).await.unwrap_err()),
            "Person not found."
        );
        assert_eq!(message(client.speakers("ab12").await.unwrap_err()), "You can only edit your own uploads.");
    }

    #[tokio::test]
    async fn refuses_a_label_that_is_no_speaker_label() {
        let (base, seen) = mock(vec![]).await;
        assert!(test_client(&base).set_speaker_person("ab12", "../reviewed", None).await.is_err());
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn refuses_a_clip_id_that_is_no_video_id() {
        let (base, seen) = mock(vec![]).await;
        assert!(test_client(&base).clip_context("../upload/token").await.is_err());
        assert!(seen.lock().unwrap().is_empty());
    }

    /// Corrects, reviews and reverts a clip on a real Fireshare, as the clip editor does:
    /// `FIRESHARE_URL=… FIRESHARE_TOKEN=fsk_… FIRESHARE_VIDEO=<video id> [FIRESHARE_OTHER_TOKEN=fsk_… of an
    /// account that may not edit it] cargo test live_review -- --ignored --nocapture`.
    /// Leaves the clip uncorrected and awaiting review.
    #[tokio::test]
    #[ignore]
    async fn live_review() {
        let (Ok(url), Ok(token), Ok(video)) =
            (std::env::var("FIRESHARE_URL"), std::env::var("FIRESHARE_TOKEN"), std::env::var("FIRESHARE_VIDEO"))
        else {
            eprintln!("FIRESHARE_URL, FIRESHARE_TOKEN or FIRESHARE_VIDEO not set, skipping");
            return;
        };
        let client = Client::new(&url, &token).unwrap();
        let state = |states: ReviewStates| states.clips.into_iter().next().unwrap();
        let scribe = client.clip_context(&video).await.unwrap().transcript.expect("a transcript");
        assert_eq!(scribe.correction, None, "start from an uncorrected clip");
        let mut words: Vec<CorrectionWord> = scribe
            .words
            .iter()
            .map(|w| CorrectionWord {
                text: w.text.clone(),
                start: w.start,
                end: w.end,
                speaker: w.speaker.clone(),
                logprob: w.logprob,
            })
            .collect();
        words[0].text = "corrected".into();
        words[0].logprob = None;
        let save = CorrectionSave {
            extends: None,
            revision: None,
            transcription: None,
            words,
            persons: Default::default(),
            untouched: Vec::new(),
        };
        let started = client.save_correction(&video, &save).await.unwrap().correction;

        let corrected = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(corrected.words[0].text, "corrected");
        assert!(!corrected.words[0].unsure && corrected.words[0].logprob.is_none());
        assert_eq!(corrected.correction.as_ref().map(|c| c.id.as_str()), Some(started.id.as_str()));
        let next = CorrectionSave { extends: Some(started.id.clone()), revision: started.revision, ..save.clone() };
        let extended = client.save_correction(&video, &next).await.unwrap().correction;
        assert_eq!(extended.id, started.id);
        let s = state(client.review_states(std::slice::from_ref(&video)).await.unwrap());
        assert_eq!((s.review_state, s.has_correction), (Some(ReviewState::AwaitingReview), true));

        let review = client.set_reviewed(&video, true).await.unwrap();
        assert_eq!(review.state, Some(ReviewState::Reviewed));
        let s = state(client.review_states(std::slice::from_ref(&video)).await.unwrap());
        assert_eq!(s.review_state, Some(ReviewState::Reviewed), "a reviewed clip leaves the queue");
        assert_eq!(client.set_reviewed(&video, false).await.unwrap().state, Some(ReviewState::AwaitingReview));
        client.set_reviewed(&video, true).await.unwrap();

        client.revert_correction(&video, None).await.unwrap();
        let reverted = client.clip_context(&video).await.unwrap();
        assert_eq!(reverted.transcript.unwrap(), scribe, "Revert to Scribe brings Scribe's transcript back");
        assert_eq!(reverted.review.state, Some(ReviewState::AwaitingReview));
        let e = client
            .save_correction(&video, &CorrectionSave { extends: Some(started.id.clone()), ..save })
            .await
            .unwrap_err();
        assert!(matches!(e, AppError::CorrectionReset(_)), "{e:?}");

        if let Ok(other) = std::env::var("FIRESHARE_OTHER_TOKEN") {
            let e = Client::new(&url, &other).unwrap().clip_context(&video).await.unwrap_err();
            assert_eq!(message(e), "Your account may not review this clip.");
        }
        println!("live review of {video}: ok");
    }

    /// Uploads a real file to a real Fireshare, twice (the second time must find it):
    /// `FIRESHARE_URL=… FIRESHARE_TOKEN=fsk_… FIRESHARE_CLIP=<mp4> cargo test live_upload -- --ignored --nocapture`.
    /// Names and fixes Speakers on a real Fireshare as the clip editor does, before and after a
    /// Correction: `FIRESHARE_URL=… FIRESHARE_TOKEN=fsk_… FIRESHARE_VIDEO=<video id of an uncorrected
    /// clip whose Speakers are speaker_0 and speaker_1, with a word of speaker_0 after its first>
    /// cargo test live_speakers -- --ignored --nocapture`. Fireshare needs a Person. Leaves the clip
    /// uncorrected with its Speakers unnamed.
    #[tokio::test]
    #[ignore]
    async fn live_speakers() {
        let (Ok(url), Ok(token), Ok(video)) =
            (std::env::var("FIRESHARE_URL"), std::env::var("FIRESHARE_TOKEN"), std::env::var("FIRESHARE_VIDEO"))
        else {
            eprintln!("FIRESHARE_URL, FIRESHARE_TOKEN or FIRESHARE_VIDEO not set, skipping");
            return;
        };
        let client = Client::new(&url, &token).unwrap();
        let speaker = |t: &ClipTranscript, label: &str| t.speakers.iter().find(|s| s.label == label).cloned().unwrap();
        let person = client.speakers(&video).await.unwrap().persons.first().cloned().expect("a Person on Fireshare");

        // Names only: through the Speaker route, no Correction.
        let view = client.set_speaker_person(&video, "speaker_1", Some(person.id)).await.unwrap().speaker;
        assert_eq!((view.status, view.person_id), (SpeakerStatus::Confirmed, Some(person.id)));
        let t = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(t.correction, None, "naming alone starts no Correction");
        assert_eq!(speaker(&t, "speaker_1").name.as_deref(), Some(person.name.as_str()));

        // A word split off into a new Speaker (N) and named, as one Correction save.
        let mut words: Vec<CorrectionWord> = t
            .words
            .iter()
            .map(|w| CorrectionWord {
                text: w.text.clone(),
                start: w.start,
                end: w.end,
                speaker: w.speaker.clone(),
                logprob: w.logprob,
            })
            .collect();
        words[1].speaker = "speaker_2".into();
        words[1].logprob = None;
        let persons = [("speaker_1".to_owned(), Some(person.id)), ("speaker_2".to_owned(), Some(person.id))].into();
        let save = CorrectionSave {
            extends: None,
            revision: None,
            transcription: None,
            words,
            persons,
            untouched: Vec::new(),
        };
        let started = client.save_correction(&video, &save).await.unwrap().correction;
        let t = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(t.words[1].speaker, "speaker_2");
        let split = speaker(&t, "speaker_2");
        assert_eq!(
            (split.status, split.person_id, split.has_voice),
            (SpeakerStatus::Confirmed, Some(person.id), false)
        );
        assert!(speaker(&t, "speaker_0").has_voice, "Scribe's Speakers have a voice once embedded");

        // Naming on a corrected clip goes into the Correction.
        let view = client.set_speaker_person(&video, "speaker_2", None).await.unwrap().speaker;
        assert_eq!(view.status, SpeakerStatus::Anonymous);
        let t = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(speaker(&t, "speaker_2").person_id, None);
        assert_eq!(t.correction.map(|c| c.id), Some(started.id));

        client.revert_correction(&video, None).await.unwrap();
        client.set_speaker_person(&video, "speaker_1", None).await.unwrap();
        let e = client.set_speaker_person(&video, "speaker_1", Some(u32::MAX)).await.unwrap_err();
        assert_eq!(message(e), "Person not found.");
        println!("live speakers of {video}: ok");
    }
}
