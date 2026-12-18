//! Calls to Fireshare's API-token routes: uploads (`/api/upload/token*`), review states
//! (`/api/clips/review-states`) and a clip's Transcript review (`/api/clips/<id>/…`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use bytes::Bytes;
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::sync::CancellationToken;

use super::{
    ClipContext, ClipReview, ClipReviewState, ClipStep, ClipTranscript, CorrectionMeta, CorrectionSave,
    FireshareOptions, FolderRule, Game, Laughter, Person, ReviewState, ScribeStatus, SpeakerList, SpeakerStatus, Tag,
    TranscriptSpeaker, TranscriptWord, UploadMeta, UploadResult, hash,
};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::media::ffmpeg::ProgressFn;

/// Chunk size of an upload. Small enough for a reverse proxy's default body limit.
pub const CHUNK_BYTES: u64 = 8 * 1024 * 1024;
/// A chunk's body is streamed in slices of this size, for the progress bar.
const SLICE_BYTES: usize = 256 * 1024;
const RETRY_DELAYS: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(3), Duration::from_secs(9)];
const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);
/// The most video ids the batch review-state route takes in one request.
const REVIEW_BATCH: usize = 500;

pub struct Client {
    base: String,
    token: String,
    http: reqwest::Client,
    chunk_bytes: u64,
    retry_delays: Vec<Duration>,
}

/// `https://clips.example.com/` → `https://clips.example.com`. A scheme is required.
pub fn normalize_url(raw: &str) -> AppResult<String> {
    let url = raw.trim().trim_end_matches('/');
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://"));
    match rest {
        Some(host) if !host.is_empty() => Ok(url.to_owned()),
        _ => Err(AppError::Fireshare("Start the URL with https:// or http://".into())),
    }
}

/// The link to a video page, from a server-relative path such as `/w/<id>`.
pub fn share_url(base: &str, path: &str) -> String {
    format!("{base}/{}", path.trim_start_matches('/'))
}

/// `(offset, length)` of each chunk.
pub fn chunk_plan(size: u64, chunk: u64) -> AppResult<Vec<(u64, u64)>> {
    if size == 0 {
        return Err(AppError::Fireshare("the file is empty".into()));
    }
    Ok((0..size.div_ceil(chunk)).map(|i| (i * chunk, chunk.min(size - i * chunk))).collect())
}

/// What a non-success answer means for the user.
pub fn status_error(status: StatusCode, body: &str) -> AppError {
    let msg = match status.as_u16() {
        401 => {
            "Fireshare rejected the API token. It may have been deleted, or its account was disabled or lost its permissions."
                .into()
        }
        403..=405 => "This server has no API token routes. Is it Fireshare 1.8 or newer?".into(),
        415 => "Fireshare says the file has no video stream.".into(),
        400 => serde_json::from_str::<ServerMessage>(body)
            .ok()
            .and_then(|m| m.message.or(m.error))
            .unwrap_or_else(|| body.trim().to_owned()),
        _ => {
            let text: String = body.trim().chars().take(200).collect();
            format!("HTTP {}: {text}", status.as_u16())
        }
    };
    AppError::Fireshare(msg)
}

#[derive(Deserialize)]
struct ServerMessage {
    message: Option<String>,
    error: Option<String>,
    code: Option<String>,
}

/// The `code` of Fireshare's refusal of a save that extends a Correction that is gone.
const CORRECTION_RESET: &str = "correction_reset";

/// What a non-success answer of a clip's Transcript or review route means. Fireshare's own message
/// (missing edit rights, unknown clip, malformed save) goes to the UI as it is; the reset refusal is
/// its own kind.
fn clip_error(status: StatusCode, body: &str) -> AppError {
    let reply = serde_json::from_str::<ServerMessage>(body).ok();
    let text = reply.as_ref().and_then(|m| m.error.clone().or_else(|| m.message.clone()));
    if status == StatusCode::CONFLICT && reply.as_ref().and_then(|m| m.code.as_deref()) == Some(CORRECTION_RESET) {
        return AppError::CorrectionReset(text.unwrap_or_else(|| "The correction was reset.".into()));
    }
    match (status.as_u16(), text) {
        (401, _) => status_error(status, body),
        (400..=499, Some(text)) => AppError::Fireshare(text),
        // A refusal with no message of Fireshare's: the account, not the server version, is the problem.
        (403, None) => AppError::Fireshare("This Fireshare account may not edit this clip.".into()),
        (404 | 405, None) => {
            AppError::Fireshare("This Fireshare has no transcript review. Update it to review transcripts here.".into())
        }
        _ => status_error(status, body),
    }
}

/// Fireshare's body of a Correction save; a word's `logprob` only when it has one.
fn correction_body(save: &CorrectionSave) -> serde_json::Value {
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
    serde_json::json!({ "extends": save.extends, "words": words, "persons": save.persons })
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
    correction: Option<RawCorrection>,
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
    status: String,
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
        Self { id: c.id, created_at: c.created_at, saved_by: mention_name(c.saved_by), saved_at: c.saved_at }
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
            correction: t.correction.map(CorrectionMeta::from),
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

#[derive(Deserialize)]
struct CheckReply {
    username: String,
}

#[derive(Deserialize)]
struct ExistsReply {
    exists: bool,
    url: Option<String>,
}

#[derive(Deserialize)]
struct ReviewStatesReply {
    clips: Vec<RawReviewState>,
}

#[derive(Deserialize)]
struct RawReviewState {
    video_id: String,
    scribe_status: Option<ScribeStatus>,
    review_state: Option<ReviewState>,
    has_correction: bool,
}

#[derive(Deserialize)]
struct PartialReply {
    received: u32,
}

#[derive(Deserialize)]
struct DuplicateReply {
    url: Option<String>,
}

#[derive(Deserialize)]
struct RawOptions {
    default_folder: Option<String>,
    #[serde(default)]
    games: Vec<Game>,
    #[serde(default)]
    tags: Vec<Tag>,
    #[serde(default)]
    folder_rules: RawFolderRules,
}

#[derive(Deserialize, Default)]
struct RawFolderRules {
    #[serde(default)]
    video: Vec<RawFolderRule>,
}

#[derive(Deserialize)]
struct RawFolderRule {
    folder: String,
    game_id: u32,
}

/// The answer to one chunk.
enum ChunkReply {
    /// 202: the server holds `received` parts of the set.
    Partial(u32),
    /// 201: the last part completed the file.
    Done,
    /// 409: the finished file is already in the library.
    Duplicate(Option<String>),
}

/// Share links of the uploads of this app run, by server and video id. The server only knows
/// an upload once its background scan ran, so `exists` misses a clip uploaded seconds ago and a
/// second upload would land as a second copy.
static UPLOADED: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);

fn uploaded(base: &str, video_id: &str) -> Option<String> {
    UPLOADED.lock().expect("uploaded lock").as_ref()?.get(&(base.to_owned(), video_id.to_owned())).cloned()
}

fn remember_upload(base: &str, video_id: &str, url: &str) {
    UPLOADED
        .lock()
        .expect("uploaded lock")
        .get_or_insert_with(HashMap::new)
        .insert((base.to_owned(), video_id.to_owned()), url.to_owned());
}

/// A per-upload id that differs between restarts of the same file.
fn new_check_sum(video_id: &str) -> String {
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("sr{video_id}{:08x}", nanos ^ seq.wrapping_mul(0x9E37_79B9))
}

/// The error and its causes, e.g. "error sending request: connection refused".
pub(super) fn error_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut source = e.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}

/// The HTTP client for all calls to Fireshare.
pub(super) fn http_client() -> AppResult<reqwest::Client> {
    // Same provider as the updater; whichever builds a client first installs it.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        // An 8 MiB chunk at ~250 kbit/s.
        .timeout(Duration::from_secs(300))
        .user_agent(concat!("SteamReplay/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Fireshare(format!("could not set up HTTP: {}", error_chain(&e))))
}

impl Client {
    pub fn new(url: &str, token: &str) -> AppResult<Self> {
        Ok(Self {
            base: normalize_url(url)?,
            token: token.trim().to_owned(),
            http: http_client()?,
            chunk_bytes: CHUNK_BYTES,
            retry_delays: RETRY_DELAYS.to_vec(),
        })
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(format!("{}{path}", self.base)).bearer_auth(&self.token)
    }

    fn unreachable(&self, e: &reqwest::Error) -> AppError {
        AppError::Fireshare(format!("Cannot reach {}: {}", self.base, error_chain(e)))
    }

    async fn send(&self, req: RequestBuilder, cancel: &CancellationToken) -> AppResult<Response> {
        tokio::select! {
            _ = cancel.cancelled() => Err(AppError::Cancelled),
            r = req.send() => r.map_err(|e| self.unreachable(&e)),
        }
    }

    /// The body of a 2xx answer as JSON, else the matching error.
    async fn json<T: serde::de::DeserializeOwned>(&self, resp: Response) -> AppResult<T> {
        let status = resp.status();
        let body = resp.text().await.map_err(|e| self.unreachable(&e))?;
        if !status.is_success() {
            return Err(status_error(status, &body));
        }
        serde_json::from_str(&body).map_err(|_| status_error(status, &body))
    }

    /// The token's user name.
    pub async fn check(&self) -> AppResult<String> {
        let resp = self.send(self.get("/api/upload/token"), &CancellationToken::new()).await?;
        Ok(self.json::<CheckReply>(resp).await?.username)
    }

    /// Deletes this token on the server. A server without the route (404/405) keeps it.
    pub async fn revoke(&self) -> AppResult<()> {
        let req = self.http.delete(format!("{}/api/upload/token", self.base)).bearer_auth(&self.token);
        let resp = self.send(req, &CancellationToken::new()).await?;
        let status = resp.status();
        if status.is_success() || matches!(status.as_u16(), 404 | 405) {
            return Ok(());
        }
        Err(status_error(status, &resp.text().await.unwrap_or_default()))
    }

    /// Games, tags and folder rules an upload may use.
    pub async fn options(&self) -> AppResult<FireshareOptions> {
        let resp = self.send(self.get("/api/upload/token/options"), &CancellationToken::new()).await?;
        let raw: RawOptions = self.json(resp).await?;
        Ok(FireshareOptions {
            default_folder: raw.default_folder,
            games: raw.games,
            tags: raw.tags,
            folder_rules: raw
                .folder_rules
                .video
                .into_iter()
                .map(|r| FolderRule { folder: r.folder, game_id: r.game_id })
                .collect(),
        })
    }

    /// The share link of the video with this id, if the server has it.
    pub async fn exists(&self, video_id: &str, cancel: &CancellationToken) -> AppResult<Option<String>> {
        // A hex digest, nothing to escape.
        let req = self.get(&format!("/api/upload/token/exists?video_id={video_id}"));
        let reply: ExistsReply = self.json(self.send(req, cancel).await?).await?;
        Ok(reply.exists.then(|| share_url(&self.base, reply.url.as_deref().unwrap_or(&format!("/w/{video_id}")))))
    }

    /// Scribe status, Review state and Correction flag of the clips with these ids that this token may
    /// edit; ids the server doesn't know or the account may not edit are left out. `None`: the server has
    /// no review route (404/405), so there is nothing to show and nothing wrong.
    pub async fn review_states(&self, video_ids: &[String]) -> AppResult<Option<Vec<ClipReviewState>>> {
        let mut out = Vec::new();
        for batch in video_ids.chunks(REVIEW_BATCH) {
            let req = self
                .http
                .post(format!("{}/api/clips/review-states", self.base))
                .bearer_auth(&self.token)
                .json(&serde_json::json!({ "video_ids": batch }));
            let resp = self.send(req, &CancellationToken::new()).await?;
            if matches!(resp.status().as_u16(), 404 | 405) {
                return Ok(None);
            }
            let reply: ReviewStatesReply = self.json(resp).await?;
            out.extend(reply.clips.into_iter().map(|c| ClipReviewState {
                video_id: c.video_id,
                scribe_status: c.scribe_status,
                review_state: c.review_state,
                has_correction: c.has_correction,
            }));
        }
        Ok(Some(out))
    }

    /// A request to the clip route `/api/clips/<video id><rest>`. Only a hex video id names a clip.
    fn clip_request(&self, method: reqwest::Method, video_id: &str, rest: &str) -> AppResult<RequestBuilder> {
        if video_id.is_empty() || !video_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::Fireshare(format!("`{video_id}` is no Fireshare video id")));
        }
        Ok(self.http.request(method, format!("{}/api/clips/{video_id}{rest}", self.base)).bearer_auth(&self.token))
    }

    /// Sends a clip-route request; the answer's body if it succeeded, else the matching error.
    async fn clip_send(&self, req: RequestBuilder) -> AppResult<String> {
        let resp = self.send(req, &CancellationToken::new()).await?;
        let status = resp.status();
        let body = resp.text().await.map_err(|e| self.unreachable(&e))?;
        if !status.is_success() {
            return Err(clip_error(status, &body));
        }
        Ok(body)
    }

    async fn clip_json<T: serde::de::DeserializeOwned>(&self, req: RequestBuilder) -> AppResult<T> {
        let body = self.clip_send(req).await?;
        serde_json::from_str(&body)
            .map_err(|e| AppError::Fireshare(format!("Fireshare sent an answer SteamReplay can't read: {e}")))
    }

    /// What the clip editor needs of a clip's Clip Context.
    pub async fn clip_context(&self, video_id: &str) -> AppResult<ClipContext> {
        let req = self.clip_request(reqwest::Method::GET, video_id, "/context")?;
        Ok(self.clip_json::<RawContext>(req).await?.into())
    }

    /// Saves the whole Correction: starts one (`extends: None`) or extends the one named. A save
    /// that extends a Correction that is gone is refused with [`AppError::CorrectionReset`].
    pub async fn save_correction(&self, video_id: &str, save: &CorrectionSave) -> AppResult<CorrectionMeta> {
        let req = self.clip_request(reqwest::Method::PUT, video_id, "/correction")?.json(&correction_body(save));
        Ok(self.clip_json::<RawCorrection>(req).await?.into())
    }

    /// Revert to Scribe: deletes the clip's Correction (and its reviewed mark).
    pub async fn revert_correction(&self, video_id: &str) -> AppResult<()> {
        self.clip_send(self.clip_request(reqwest::Method::DELETE, video_id, "/correction")?).await.map(|_| ())
    }

    /// Marks the clip reviewed, or removes the mark; the clip's new review section.
    pub async fn set_reviewed(&self, video_id: &str, reviewed: bool) -> AppResult<ClipReview> {
        let method = if reviewed { reqwest::Method::PUT } else { reqwest::Method::DELETE };
        let req = self.clip_request(method, video_id, "/reviewed")?;
        Ok(self.clip_json::<RawReview>(req).await?.into())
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
    /// On a clip with a Correction, Fireshare stores the name in the Correction.
    pub async fn set_speaker_person(
        &self,
        video_id: &str,
        label: &str,
        person_id: Option<u32>,
    ) -> AppResult<TranscriptSpeaker> {
        if label.is_empty() || !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(AppError::Fireshare(format!("`{label}` is no Speaker label")));
        }
        let req = self
            .clip_request(reqwest::Method::PUT, video_id, &format!("/speakers/{label}"))?
            .json(&serde_json::json!({ "person_id": person_id }));
        Ok(self.clip_json::<RawSpeaker>(req).await?.into())
    }

    /// Uploads the file in chunks, unless the server already has it.
    pub async fn upload(
        &self,
        path: &Path,
        meta: &UploadMeta,
        on_progress: &ProgressFn,
        cancel: &CancellationToken,
    ) -> AppResult<UploadResult> {
        let video_id = {
            let p = path.to_owned();
            tokio::task::spawn_blocking(move || hash::video_id(&p))
                .await
                .map_err(|e| AppError::Io(format!("background task failed: {e}")))??
        };
        let result = |url: Option<String>, duplicate| UploadResult {
            url: url.unwrap_or_else(|| share_url(&self.base, &format!("/w/{video_id}"))),
            video_id: video_id.clone(),
            duplicate,
        };
        if let Some(url) = uploaded(&self.base, &video_id) {
            return Ok(result(Some(url), true));
        }
        if let Some(url) = self.exists(&video_id, cancel).await? {
            return Ok(result(Some(url), true));
        }
        let done = self.send_file(path, &video_id, meta, on_progress, cancel).await?;
        let url = done.0.map(|u| share_url(&self.base, &u));
        let r = result(url, done.1);
        remember_upload(&self.base, &video_id, &r.url);
        Ok(r)
    }

    /// Sends the chunks. Returns the server-relative link if the server named one, and whether
    /// the clip was already there.
    async fn send_file(
        &self,
        path: &Path,
        video_id: &str,
        meta: &UploadMeta,
        on_progress: &ProgressFn,
        cancel: &CancellationToken,
    ) -> AppResult<(Option<String>, bool)> {
        let size = tokio::fs::metadata(path).await.map_err(|e| AppError::io(path.display(), e))?.len();
        let plan = chunk_plan(size, self.chunk_bytes)?;
        let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "clip.mp4".into());
        let mut file = tokio::fs::File::open(path).await.map_err(|e| AppError::io(path.display(), e))?;
        let mut restarted = false;
        'set: loop {
            let check_sum = new_check_sum(video_id);
            for (i, &(offset, len)) in plan.iter().enumerate() {
                let part = i as u32 + 1;
                let mut buf = vec![0; len as usize];
                file.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| AppError::io(path.display(), e))?;
                file.read_exact(&mut buf).await.map_err(|e| AppError::io(path.display(), e))?;
                let chunk = Chunk {
                    data: Bytes::from(buf),
                    part,
                    total: plan.len() as u32,
                    check_sum: &check_sum,
                    file_name: &file_name,
                    size,
                    offset,
                };
                match self.send_chunk(&chunk, meta, on_progress, cancel).await? {
                    ChunkReply::Partial(received) if received >= part => {}
                    ChunkReply::Partial(received) => {
                        // The server lost the set (its sweep ran), or an earlier last chunk did
                        // complete the file and only its answer was lost.
                        if self.exists(video_id, cancel).await?.is_some() {
                            return Ok((None, false));
                        }
                        if restarted {
                            return Err(AppError::Fireshare(format!(
                                "the server lost the uploaded parts twice (it holds {received} of {part})"
                            )));
                        }
                        log::warn!("fireshare holds {received} of {part} parts; restarting the upload");
                        restarted = true;
                        continue 'set;
                    }
                    ChunkReply::Done => {
                        on_progress(1.0);
                        return Ok((None, false));
                    }
                    ChunkReply::Duplicate(url) => return Ok((url, true)),
                }
            }
            return Err(AppError::Fireshare("the server did not confirm the last part".into()));
        }
    }

    /// Sends one chunk, retrying network errors, 5xx and 429.
    async fn send_chunk(
        &self,
        chunk: &Chunk<'_>,
        meta: &UploadMeta,
        on_progress: &ProgressFn,
        cancel: &CancellationToken,
    ) -> AppResult<ChunkReply> {
        let mut attempt = 0;
        loop {
            let req = self
                .http
                .post(format!("{}/api/upload/token/chunked", self.base))
                .bearer_auth(&self.token)
                .multipart(chunk.form(meta, on_progress)?);
            let wait = match self.send(req, cancel).await {
                Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                Err(e) => Err(e),
                Ok(resp) => {
                    let status = resp.status();
                    let retry_after = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
                        .map(|s| Duration::from_secs(s).min(MAX_RETRY_AFTER));
                    let body = resp.text().await.map_err(|e| self.unreachable(&e))?;
                    match status.as_u16() {
                        201 => return Ok(ChunkReply::Done),
                        202 => {
                            let reply: PartialReply =
                                serde_json::from_str(&body).map_err(|_| status_error(status, &body))?;
                            return Ok(ChunkReply::Partial(reply.received));
                        }
                        409 => {
                            let reply = serde_json::from_str::<DuplicateReply>(&body).ok();
                            return Ok(ChunkReply::Duplicate(reply.and_then(|r| r.url)));
                        }
                        429 => Ok(retry_after.unwrap_or(MAX_RETRY_AFTER)),
                        500..=599 => Err(status_error(status, &body)),
                        _ => return Err(status_error(status, &body)),
                    }
                }
            };
            let Some(&delay) = self.retry_delays.get(attempt) else {
                return Err(match wait {
                    Err(e) => e,
                    Ok(_) => AppError::Fireshare("Fireshare is busy (429); try again later".into()),
                });
            };
            let delay = wait.as_ref().map_or(delay, |&d| d);
            if let Err(e) = &wait {
                log::warn!("fireshare chunk {} of {} failed, retrying: {e}", chunk.part, chunk.total);
            }
            attempt += 1;
            tokio::select! {
                _ = cancel.cancelled() => return Err(AppError::Cancelled),
                _ = tokio::time::sleep(delay) => {}
            }
        }
    }
}

struct Chunk<'a> {
    data: Bytes,
    part: u32,
    total: u32,
    check_sum: &'a str,
    file_name: &'a str,
    /// Of the whole file.
    size: u64,
    offset: u64,
}

impl Chunk<'_> {
    /// The multipart body. The blob is streamed in slices so progress follows the bytes sent.
    fn form(&self, meta: &UploadMeta, on_progress: &ProgressFn) -> AppResult<reqwest::multipart::Form> {
        use reqwest::multipart::{Form, Part};
        let data = self.data.clone();
        let (offset, size) = (self.offset, self.size as f64);
        let progress = on_progress.clone();
        let slices = (0..data.len().div_ceil(SLICE_BYTES)).map(move |i| {
            let end = ((i + 1) * SLICE_BYTES).min(data.len());
            progress((offset + end as u64) as f64 / size);
            Ok::<Bytes, std::io::Error>(data.slice(i * SLICE_BYTES..end))
        });
        let body = reqwest::Body::wrap_stream(futures_util::stream::iter(slices));
        let blob = Part::stream_with_length(body, self.data.len() as u64)
            .file_name("blob")
            .mime_str("application/octet-stream")
            .map_err(|e| AppError::Fireshare(e.to_string()))?;
        let mut form = Form::new()
            .text("chunkPart", self.part.to_string())
            .text("totalChunks", self.total.to_string())
            .text("checkSum", self.check_sum.to_owned())
            .text("fileName", self.file_name.to_owned())
            .text("fileSize", self.size.to_string());
        if let Some(t) = meta.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            form = form.text("title", t.to_owned());
        }
        if let Some(g) = meta.game_id {
            form = form.text("game_id", g.to_string());
        }
        if !meta.tag_ids.is_empty() {
            form = form.text("tag_ids", meta.tag_ids.iter().map(u32::to_string).collect::<Vec<_>>().join(","));
        }
        if let Some(f) = meta.folder.as_deref().filter(|f| !f.is_empty()) {
            form = form.text("folder", f.to_owned());
        }
        Ok(form.part("blob", blob))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::{CorrectionWord, test_server};
    use super::*;

    #[test]
    fn normalizes_urls() {
        assert_eq!(normalize_url(" https://clips.example.com// ").unwrap(), "https://clips.example.com");
        assert_eq!(normalize_url("http://192.168.1.5:8080").unwrap(), "http://192.168.1.5:8080");
        assert_eq!(normalize_url("HTTPS://Clips.example.com/").unwrap(), "HTTPS://Clips.example.com");
        assert!(normalize_url("clips.example.com").is_err());
        assert!(normalize_url("https://").is_err());
        assert!(normalize_url("").is_err());
    }

    #[test]
    fn builds_share_urls() {
        assert_eq!(share_url("https://c.example", "/w/abc"), "https://c.example/w/abc");
        assert_eq!(share_url("https://c.example", "w/abc"), "https://c.example/w/abc");
    }

    #[test]
    fn plans_chunks() {
        const C: u64 = CHUNK_BYTES;
        assert_eq!(chunk_plan(1, C).unwrap(), vec![(0, 1)]);
        assert_eq!(chunk_plan(C, C).unwrap(), vec![(0, C)]);
        assert_eq!(chunk_plan(C + 1, C).unwrap(), vec![(0, C), (C, 1)]);
        assert_eq!(chunk_plan(10, 4).unwrap(), vec![(0, 4), (4, 4), (8, 2)]);
        assert!(chunk_plan(0, C).is_err());
    }

    fn message(e: AppError) -> String {
        match e {
            AppError::Fireshare(m) => m,
            other => panic!("not a Fireshare error: {other:?}"),
        }
    }

    #[test]
    fn maps_error_statuses() {
        assert!(
            message(status_error(StatusCode::UNAUTHORIZED, "Invalid API token.")).contains("rejected the API token")
        );
        assert!(message(status_error(StatusCode::NOT_FOUND, "<html>")).contains("no API token routes"));
        assert!(message(status_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "")).contains("no video stream"));
        assert_eq!(
            message(status_error(
                StatusCode::BAD_REQUEST,
                r#"{"error":"unknown_game","message":"No game named \"X\""}"#
            )),
            "No game named \"X\""
        );
        assert_eq!(
            message(status_error(StatusCode::BAD_REQUEST, "Unsupported file type.\n")),
            "Unsupported file type."
        );
        let long = "x".repeat(500);
        let m = message(status_error(StatusCode::BAD_GATEWAY, &long));
        assert!(m.starts_with("HTTP 502: ") && m.len() == "HTTP 502: ".len() + 200);
    }

    /// The scripted test server, insisting on the test token.
    async fn mock(script: Vec<(u16, &'static str)>) -> (String, Arc<Mutex<Vec<String>>>) {
        test_server::serve(script, Some("Bearer fsk_test")).await
    }

    fn test_client(base: &str) -> Client {
        let mut c = Client::new(base, "fsk_test").unwrap();
        c.chunk_bytes = 4;
        c.retry_delays = vec![Duration::ZERO; 3];
        c
    }

    fn clip() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Deadlock_2026.mp4");
        std::fs::write(&path, b"0123456789").unwrap();
        (dir, path)
    }

    fn field(req: &str, name: &str) -> String {
        let marker = format!("name=\"{name}\"");
        let at = req.find(&marker).unwrap_or_else(|| panic!("no {name} in {req}"));
        let start = at + req[at..].find("\r\n\r\n").unwrap() + 4;
        req[start..].split("\r\n").next().unwrap().to_owned()
    }

    use std::path::PathBuf;

    #[tokio::test]
    async fn uploads_in_chunks_and_retries_a_failed_chunk() {
        let (base, seen) = mock(vec![
            (200, r#"{"exists":false}"#),
            (202, r#"{"status":"partial","received":1,"total":3}"#),
            (500, "boom"),
            (202, r#"{"status":"partial","received":2,"total":3}"#),
            (201, r#"{"status":"accepted"}"#),
        ])
        .await;
        let (_dir, path) = clip();
        let meta = UploadMeta {
            title: Some("Ace".into()),
            game_id: Some(7),
            tag_ids: vec![1, 3],
            folder: Some("Deadlock".into()),
        };
        let fractions = Arc::new(Mutex::new(Vec::new()));
        let f = fractions.clone();
        let progress: ProgressFn = Arc::new(move |x| f.lock().unwrap().push(x));
        let r = test_client(&base).upload(&path, &meta, &progress, &CancellationToken::new()).await.unwrap();

        let id = hash::video_id(&path).unwrap();
        assert_eq!(r, UploadResult { url: format!("{base}/w/{id}"), video_id: id.clone(), duplicate: false });
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 5);
        assert!(seen[0].starts_with(&format!("GET /api/upload/token/exists?video_id={id} ")));
        let parts: Vec<String> = seen[1..].iter().map(|r| field(r, "chunkPart")).collect();
        assert_eq!(parts, ["1", "2", "2", "3"]);
        for r in &seen[1..] {
            assert!(r.starts_with("POST /api/upload/token/chunked "));
            assert_eq!(field(r, "totalChunks"), "3");
            assert_eq!(field(r, "fileSize"), "10");
            assert_eq!(field(r, "fileName"), "Deadlock_2026.mp4");
            assert_eq!(field(r, "title"), "Ace");
            assert_eq!(field(r, "game_id"), "7");
            assert_eq!(field(r, "tag_ids"), "1,3");
            assert_eq!(field(r, "folder"), "Deadlock");
            assert_eq!(field(r, "checkSum"), field(&seen[1], "checkSum"));
        }
        assert_eq!(field(&seen[4], "blob"), "89");
        assert_eq!(fractions.lock().unwrap().last(), Some(&1.0));
    }

    #[tokio::test]
    async fn restarts_once_when_the_server_lost_the_parts() {
        let (base, seen) = mock(vec![
            (200, r#"{"exists":false}"#),
            (202, r#"{"received":1,"total":3}"#),
            (202, r#"{"received":1,"total":3}"#),
            (200, r#"{"exists":false}"#),
            (202, r#"{"received":1,"total":3}"#),
            (202, r#"{"received":2,"total":3}"#),
            (201, r#"{"status":"accepted"}"#),
        ])
        .await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let r = test_client(&base)
            .upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new())
            .await
            .unwrap();
        assert!(!r.duplicate);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 7);
        assert!(seen[3].starts_with("GET /api/upload/token/exists"));
        assert_ne!(field(&seen[1], "checkSum"), field(&seen[4], "checkSum"));
        assert!(!seen[1].contains("name=\"title\""), "an empty title is not sent");
    }

    #[tokio::test]
    async fn skips_the_upload_of_a_known_clip() {
        let (base, seen) = mock(vec![(200, r#"{"exists":true,"url":"/w/abc"}"#)]).await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let r = test_client(&base)
            .upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new())
            .await
            .unwrap();
        assert!(r.duplicate);
        assert_eq!(r.url, format!("{base}/w/abc"));
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn does_not_upload_the_same_clip_twice_before_the_server_scanned_it() {
        let (base, seen) = mock(vec![
            (200, r#"{"exists":false}"#),
            (202, r#"{"received":1,"total":3}"#),
            (202, r#"{"received":2,"total":3}"#),
            (201, r#"{"status":"accepted"}"#),
        ])
        .await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let client = test_client(&base);
        let first = client.upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new()).await.unwrap();
        let second = client.upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new()).await.unwrap();
        assert!(!first.duplicate && second.duplicate);
        assert_eq!(first.url, second.url);
        assert_eq!(seen.lock().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn reports_a_duplicate_found_after_upload() {
        let (base, _) = mock(vec![
            (200, r#"{"exists":false}"#),
            (202, r#"{"received":1,"total":3}"#),
            (202, r#"{"received":2,"total":3}"#),
            (409, r#"{"error":"duplicate","video_id":"abc","url":"/w/abc"}"#),
        ])
        .await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let r = test_client(&base)
            .upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new())
            .await
            .unwrap();
        assert!(r.duplicate);
        assert_eq!(r.url, format!("{base}/w/abc"));
    }

    #[tokio::test]
    async fn stops_on_a_bad_token() {
        let (base, seen) = mock(vec![(200, r#"{"exists":false}"#), (401, "Invalid API token.")]).await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let e = test_client(&base)
            .upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new())
            .await
            .unwrap_err();
        assert!(message(e).contains("rejected the API token"));
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn revokes_its_token() {
        let (base, seen) = mock(vec![(200, r#"{"deleted":true}"#), (405, "")]).await;
        let client = test_client(&base);
        client.revoke().await.unwrap();
        client.revoke().await.unwrap();
        assert!(seen.lock().unwrap()[0].starts_with("DELETE /api/upload/token "));
    }

    #[tokio::test]
    async fn reads_options() {
        let (base, _) = mock(vec![(
            200,
            r##"{"default_folder":"uploads","folders":{"video":["Deadlock"],"image":[]},
                "folder_rules":{"video":[{"folder":"Deadlock","game_id":2,"game":"Deadlock"}],"image":[]},
                "games":[{"id":2,"name":"Deadlock","steamgriddb_id":5}],
                "tags":[{"id":1,"name":"ace","color":"#f00"},{"id":2,"name":"fail","color":null}]}"##,
        )])
        .await;
        let o = test_client(&base).options().await.unwrap();
        assert_eq!(o.default_folder.as_deref(), Some("uploads"));
        assert_eq!(o.games, vec![Game { id: 2, name: "Deadlock".into() }]);
        assert_eq!(o.tags[1], Tag { id: 2, name: "fail".into(), color: None });
        assert_eq!(o.folder_rules, vec![FolderRule { folder: "Deadlock".into(), game_id: 2 }]);
    }

    #[tokio::test]
    async fn reports_an_unreachable_server() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let e = test_client(&base).check().await.unwrap_err();
        assert!(message(e).starts_with(&format!("Cannot reach {base}: ")));
    }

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
        let states = test_client(&base).review_states(&ids).await.unwrap().expect("review is supported");
        assert_eq!(
            states,
            vec![
                ClipReviewState {
                    video_id: "aa".into(),
                    scribe_status: Some(ScribeStatus::Running),
                    review_state: None,
                    has_correction: false
                },
                ClipReviewState {
                    video_id: "bb".into(),
                    scribe_status: Some(ScribeStatus::Done),
                    review_state: Some(ReviewState::AwaitingReview),
                    has_correction: true
                },
                ClipReviewState {
                    video_id: "cc".into(),
                    scribe_status: Some(ScribeStatus::Failed),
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
    async fn no_ids_means_no_call() {
        let (base, seen) = mock(vec![]).await;
        assert_eq!(test_client(&base).review_states(&[]).await.unwrap(), Some(vec![]));
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn asks_for_at_most_500_ids_at_a_time() {
        let (base, seen) = mock(vec![
            (200, r#"{"clips":[{"video_id":"i0","scribe_status":"done","review_state":"reviewed","has_correction":false}]}"#),
            (200, r#"{"clips":[{"video_id":"i500","scribe_status":"done","review_state":"reviewed","has_correction":false}]}"#),
        ])
        .await;
        let ids: Vec<String> = (0..501).map(|i| format!("i{i}")).collect();
        let states = test_client(&base).review_states(&ids).await.unwrap().unwrap();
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
            assert_eq!(test_client(&base).review_states(&ids).await.unwrap(), None, "{status}");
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
            "correction": {"id": "c1", "created_at": "2026-12-01T10:00:00Z",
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
                ClipStep { name: "gemini".into(), status: "pending".into() },
                ClipStep { name: "scribe".into(), status: "done".into() },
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

    #[tokio::test]
    async fn saves_a_whole_correction() {
        let meta = r#"{"id": "c9", "created_at": "2026-12-01T10:00:00Z", "saved_by": {"username": "nico"}, "saved_at": "2026-12-01T10:00:00Z"}"#;
        let (base, seen) = mock(vec![(201, meta), (200, meta)]).await;
        let client = test_client(&base);
        let first = client.save_correction("ab12", &save_body(None)).await.unwrap();
        assert_eq!(
            first,
            CorrectionMeta {
                id: "c9".into(),
                created_at: Some("2026-12-01T10:00:00Z".into()),
                saved_by: Some("nico".into()),
                saved_at: Some("2026-12-01T10:00:00Z".into()),
            }
        );
        client.save_correction("ab12", &save_body(Some("c9"))).await.unwrap();
        let (line, body) = request(&seen, 0);
        assert!(line.starts_with("PUT /api/clips/ab12/correction "), "{line}");
        let body: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "extends": null,
                "words": [
                    {"text": "hello", "start": 0.0, "end": 0.5, "speaker": "speaker_0", "logprob": -0.1},
                    {"text": "world", "start": 0.6, "end": 1.0, "speaker": "speaker_0"}
                ],
                "persons": {"speaker_0": 3, "speaker_2": null}
            })
        );
        let body: serde_json::Value = serde_json::from_str(&request(&seen, 1).1).unwrap();
        assert_eq!(body["extends"], "c9");
    }

    #[tokio::test]
    async fn a_save_on_a_reset_correction_is_its_own_error_kind() {
        let (base, _) =
            mock(vec![(409, r#"{"error": "The correction was reset.", "code": "correction_reset"}"#)]).await;
        let e = test_client(&base).save_correction("ab12", &save_body(Some("c1"))).await.unwrap_err();
        assert!(matches!(&e, AppError::CorrectionReset(m) if m == "The correction was reset."), "{e:?}");
    }

    #[tokio::test]
    async fn passes_on_fireshares_refusal_for_missing_edit_rights() {
        let refusal = r#"{"error": "You can only edit your own uploads."}"#;
        let (base, _) = mock(vec![(403, refusal), (403, refusal), (403, refusal), (403, refusal)]).await;
        let client = test_client(&base);
        let errors = [
            client.clip_context("ab12").await.unwrap_err(),
            client.save_correction("ab12", &save_body(None)).await.unwrap_err(),
            client.revert_correction("ab12").await.unwrap_err(),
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
        for e in [client.clip_context("ab12").await.unwrap_err(), client.set_reviewed("ab12", true).await.unwrap_err()] {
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
        let (base, seen) = mock(vec![(204, "")]).await;
        test_client(&base).revert_correction("ab12").await.unwrap();
        assert!(request(&seen, 0).0.starts_with("DELETE /api/clips/ab12/correction "));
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
        let view = client.set_speaker_person("ab12", "speaker_1", Some(4)).await.unwrap();
        assert_eq!(
            (view.status, view.person_id, view.name.as_deref()),
            (SpeakerStatus::Confirmed, Some(4), Some("Ben"))
        );
        let (line, body) = request(&seen, 0);
        assert!(line.starts_with("PUT /api/clips/ab12/speakers/speaker_1 "), "{line}");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "person_id": 4 }));

        let view = client.set_speaker_person("ab12", "speaker_1", None).await.unwrap();
        assert_eq!(view.status, SpeakerStatus::Suggested);
        let body = request(&seen, 1).1;
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "person_id": null }));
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
        let state = |states: Option<Vec<ClipReviewState>>| states.unwrap().into_iter().next().unwrap();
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
        let save = CorrectionSave { extends: None, words, persons: Default::default() };
        let started = client.save_correction(&video, &save).await.unwrap();

        let corrected = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(corrected.words[0].text, "corrected");
        assert!(!corrected.words[0].unsure && corrected.words[0].logprob.is_none());
        assert_eq!(corrected.correction.as_ref().map(|c| c.id.as_str()), Some(started.id.as_str()));
        let extended = client
            .save_correction(&video, &CorrectionSave { extends: Some(started.id.clone()), ..save.clone() })
            .await
            .unwrap();
        assert_eq!(extended.id, started.id);
        let s = state(client.review_states(std::slice::from_ref(&video)).await.unwrap());
        assert_eq!((s.review_state, s.has_correction), (Some(ReviewState::AwaitingReview), true));

        let review = client.set_reviewed(&video, true).await.unwrap();
        assert_eq!(review.state, Some(ReviewState::Reviewed));
        let s = state(client.review_states(std::slice::from_ref(&video)).await.unwrap());
        assert_eq!(s.review_state, Some(ReviewState::Reviewed), "a reviewed clip leaves the queue");
        assert_eq!(client.set_reviewed(&video, false).await.unwrap().state, Some(ReviewState::AwaitingReview));
        client.set_reviewed(&video, true).await.unwrap();

        client.revert_correction(&video).await.unwrap();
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
            assert_eq!(message(e), "You can only edit your own uploads.");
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
        let view = client.set_speaker_person(&video, "speaker_1", Some(person.id)).await.unwrap();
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
        let started = client.save_correction(&video, &CorrectionSave { extends: None, words, persons }).await.unwrap();
        let t = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(t.words[1].speaker, "speaker_2");
        let split = speaker(&t, "speaker_2");
        assert_eq!(
            (split.status, split.person_id, split.has_voice),
            (SpeakerStatus::Confirmed, Some(person.id), false)
        );
        assert!(speaker(&t, "speaker_0").has_voice, "Scribe's Speakers have a voice once embedded");

        // Naming on a corrected clip goes into the Correction.
        let view = client.set_speaker_person(&video, "speaker_2", None).await.unwrap();
        assert_eq!(view.status, SpeakerStatus::Anonymous);
        let t = client.clip_context(&video).await.unwrap().transcript.unwrap();
        assert_eq!(speaker(&t, "speaker_2").person_id, None);
        assert_eq!(t.correction.map(|c| c.id), Some(started.id));

        client.revert_correction(&video).await.unwrap();
        client.set_speaker_person(&video, "speaker_1", None).await.unwrap();
        let e = client.set_speaker_person(&video, "speaker_1", Some(u32::MAX)).await.unwrap_err();
        assert_eq!(message(e), "Person not found.");
        println!("live speakers of {video}: ok");
    }

    #[tokio::test]
    #[ignore]
    async fn live_upload() {
        let (Ok(url), Ok(token), Ok(clip)) =
            (std::env::var("FIRESHARE_URL"), std::env::var("FIRESHARE_TOKEN"), std::env::var("FIRESHARE_CLIP"))
        else {
            eprintln!("FIRESHARE_URL, FIRESHARE_TOKEN or FIRESHARE_CLIP not set, skipping");
            return;
        };
        let client = Client::new(&url, &token).unwrap();
        println!("user: {}", client.check().await.unwrap());
        let options = client.options().await.unwrap();
        println!("options: {options:?}");
        let meta = UploadMeta {
            title: Some("SteamReplay live test".into()),
            game_id: options.games.first().map(|g| g.id),
            tag_ids: options.tags.iter().map(|t| t.id).take(1).collect(),
            folder: None,
        };
        let calls = Arc::new(Mutex::new(0u32));
        let c = calls.clone();
        let progress: ProgressFn = Arc::new(move |_| *c.lock().unwrap() += 1);
        let first = client.upload(Path::new(&clip), &meta, &progress, &CancellationToken::new()).await.unwrap();
        println!("first: {first:?} after {} progress reports", calls.lock().unwrap());
        let second = client.upload(Path::new(&clip), &meta, &progress, &CancellationToken::new()).await;
        println!("second: {second:?}");
    }
}
