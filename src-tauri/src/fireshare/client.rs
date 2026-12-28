//! Calls to Fireshare's API-token upload routes (`/api/upload/token*`), and the plumbing every
//! call shares. A clip's review routes (`/api/clips/…`) are in `review.rs`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use bytes::Bytes;
use reqwest::{RequestBuilder, Response, StatusCode, Url};
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::sync::CancellationToken;

use super::{FireshareOptions, FolderRule, Game, Person, Tag, TokenCheck, UploadMeta, UploadResult, hash};
use steamreplay_core::error::{AppError, AppResult, FILE_GONE, Message, error_chain};
use steamreplay_core::fireshare_answer::{TOO_LARGE, is_web_page, status_details};
use steamreplay_core::media::ffmpeg::ProgressFn;

/// Chunk size of an upload. Small enough for a reverse proxy's default body limit.
pub const CHUNK_BYTES: u64 = 8 * 1024 * 1024;
/// A chunk's body is streamed in slices of this size, for the progress bar.
const SLICE_BYTES: usize = 256 * 1024;
const RETRY_DELAYS: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(3), Duration::from_secs(9)];
const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);

pub struct Client {
    pub(super) base: String,
    pub(super) token: String,
    pub(super) http: reqwest::Client,
    chunk_bytes: u64,
    retry_delays: Vec<Duration>,
}

/// `clips.example.com/` → `https://clips.example.com`. An address without a scheme gets
/// `https://`; one typed with `http://` stays as it is. One that no request could go to is refused.
pub fn normalize_url(raw: &str) -> AppResult<String> {
    let typed = raw.trim().trim_end_matches('/');
    let lower = typed.to_ascii_lowercase();
    let url = if lower.contains("://") || lower.starts_with("http:") || lower.starts_with("https:") {
        typed.to_owned()
    } else {
        format!("https://{}", typed.trim_start_matches('/'))
    };
    let lower = url.to_ascii_lowercase();
    match lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")) {
        Some(host) if !host.is_empty() && Url::parse(&url).is_ok() => Ok(url),
        _ => Err(AppError::Fireshare("Enter the server's address, such as https://clips.example.com".into())),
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

/// What a 401 means.
const TOKEN_REJECTED: &str =
    "Fireshare rejected the API token. It may have been deleted, or its account was disabled or lost its permissions.";

/// The error of a request that got no answer.
pub(super) fn unreachable(e: &reqwest::Error) -> AppError {
    AppError::Unreachable(Message::new("Fireshare can't be reached", error_chain(e)))
}

/// The error of a clip's file that can't be read for its upload.
pub(super) fn file_error(path: &Path, e: &std::io::Error) -> AppError {
    let text = match e.kind() {
        std::io::ErrorKind::NotFound => FILE_GONE,
        _ => "The file can't be read",
    };
    AppError::Io(Message::new(text, format!("{}: {e}", path.display())))
}

/// A whole answer of Fireshare.
pub(super) struct Answer {
    pub(super) status: StatusCode,
    /// The address that answered.
    pub(super) url: String,
    pub(super) body: String,
}

impl Answer {
    pub(super) async fn read(resp: Response) -> AppResult<Self> {
        let (status, url) = (resp.status(), resp.url().to_string());
        Ok(Self { status, url, body: resp.text().await.map_err(|e| unreachable(&e))? })
    }

    /// `text` as the sentence, with this answer as the details.
    pub(super) fn says(&self, text: impl Into<String>) -> Message {
        Message::new(text, format!("{}\n{}", self.url, status_details(self.status.as_u16(), &self.body)))
    }

    /// What a non-success answer means for the user. A rejected token and a failure of the server itself
    /// (5xx) are their own kinds.
    pub(super) fn error(&self) -> AppError {
        let text = match self.status.as_u16() {
            401 => return AppError::TokenRejected(self.says(TOKEN_REJECTED)),
            code @ 500..=599 => return AppError::ServerError(self.says(format!("Fireshare had an error ({code})"))),
            403..=405 => "This server has no API token routes. Is it Fireshare 1.8 or newer?".into(),
            413 => TOO_LARGE.into(),
            415 => "Fireshare says the file has no video stream.".into(),
            code => {
                let told = if code == 400 { self.told() } else { None };
                told.unwrap_or_else(|| format!("Fireshare refused the request ({code})"))
            }
        };
        AppError::Fireshare(self.says(text))
    }

    /// What the server wrote for people: its message, or a body of plain text.
    fn told(&self) -> Option<String> {
        let body = self.body.trim();
        match serde_json::from_str::<serde_json::Value>(body) {
            Ok(_) => serde_json::from_str::<ServerMessage>(body).ok().and_then(|m| m.message.or(m.error)),
            Err(_) => (!body.is_empty() && !is_web_page(body)).then(|| body.to_owned()),
        }
    }

    /// The body of a 2xx answer as JSON, else the matching error.
    pub(super) fn json<T: serde::de::DeserializeOwned>(&self) -> AppResult<T> {
        if !self.status.is_success() {
            return Err(self.error());
        }
        serde_json::from_str(&self.body).map_err(|e| {
            let Message { text, details } = self.says(UNREADABLE);
            AppError::Fireshare(Message::new(text, format!("{}\n{e}", details.unwrap_or_default())))
        })
    }
}

/// What a success means whose body isn't what the route answers.
pub(super) const UNREADABLE: &str = "Fireshare sent an answer SteamReplay can't read";

#[derive(Deserialize)]
pub(super) struct ServerMessage {
    pub(super) message: Option<String>,
    pub(super) error: Option<String>,
    pub(super) code: Option<String>,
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
    #[serde(default)]
    persons: Vec<Person>,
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
        .map_err(|e| AppError::Fireshare(Message::new("Could not set up the connection", error_chain(&e))))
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

    /// A client with tiny chunks and no retry delay, for the scripted-server tests.
    #[cfg(test)]
    pub(crate) fn for_test(base: &str) -> Self {
        let mut c = Self::new(base, "fsk_test").unwrap();
        c.chunk_bytes = 4;
        c.retry_delays = vec![Duration::ZERO; 3];
        c
    }

    #[cfg(test)]
    pub(crate) fn with_chunks_of(mut self, bytes: u64) -> Self {
        self.chunk_bytes = bytes;
        self
    }

    /// The address of the Fireshare this talks to.
    pub fn server(&self) -> &str {
        &self.base
    }

    pub(super) fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(format!("{}{path}", self.base)).bearer_auth(&self.token)
    }

    pub(super) async fn send(&self, req: RequestBuilder, cancel: &CancellationToken) -> AppResult<Response> {
        tokio::select! {
            _ = cancel.cancelled() => Err(AppError::Cancelled),
            r = req.send() => r.map_err(|e| unreachable(&e)),
        }
    }

    /// The body of a 2xx answer as JSON, else the matching error.
    pub(super) async fn json<T: serde::de::DeserializeOwned>(&self, resp: Response) -> AppResult<T> {
        Answer::read(resp).await?.json()
    }

    /// The token's user name, or that the server rejected the token. Every other failure is an error.
    pub async fn check_token(&self) -> AppResult<TokenCheck> {
        let resp = self.send(self.get("/api/upload/token"), &CancellationToken::new()).await?;
        if resp.status() == StatusCode::UNAUTHORIZED {
            return Ok(TokenCheck::Rejected { message: TOKEN_REJECTED.into() });
        }
        Ok(TokenCheck::Connected { user: self.json::<CheckReply>(resp).await?.username })
    }

    /// Deletes this token on the server. A server without the route (404/405) keeps it.
    pub async fn revoke(&self) -> AppResult<()> {
        let req = self.http.delete(format!("{}/api/upload/token", self.base)).bearer_auth(&self.token);
        let resp = self.send(req, &CancellationToken::new()).await?;
        let status = resp.status();
        if status.is_success() || matches!(status.as_u16(), 404 | 405) {
            return Ok(());
        }
        Err(Answer::read(resp).await?.error())
    }

    /// Games, tags and folder rules an upload may use, and the Persons of the server.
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
            persons: raw.persons,
        })
    }

    /// The share link of the video with this id, if the server has it.
    pub async fn exists(&self, video_id: &str, cancel: &CancellationToken) -> AppResult<Option<String>> {
        // A hex digest, nothing to escape.
        let req = self.get(&format!("/api/upload/token/exists?video_id={video_id}"));
        let reply: ExistsReply = self.json(self.send(req, cancel).await?).await?;
        Ok(reply.exists.then(|| share_url(&self.base, reply.url.as_deref().unwrap_or(&format!("/w/{video_id}")))))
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
                .map_err(|e| AppError::Io(format!("background task failed: {e}").into()))??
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
        let size = tokio::fs::metadata(path).await.map_err(|e| file_error(path, &e))?.len();
        let plan = chunk_plan(size, self.chunk_bytes)?;
        let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "clip.mp4".into());
        let mut file = tokio::fs::File::open(path).await.map_err(|e| file_error(path, &e))?;
        let mut restarted = false;
        'set: loop {
            let check_sum = new_check_sum(video_id);
            for (i, &(offset, len)) in plan.iter().enumerate() {
                let part = i as u32 + 1;
                let mut buf = vec![0; len as usize];
                file.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| file_error(path, &e))?;
                file.read_exact(&mut buf).await.map_err(|e| file_error(path, &e))?;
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
                            return Err(AppError::Fireshare(
                                format!("the server lost the uploaded parts twice (it holds {received} of {part})")
                                    .into(),
                            ));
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
                    let retry_after = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
                        .map(|s| Duration::from_secs(s).min(MAX_RETRY_AFTER));
                    let answer = Answer::read(resp).await?;
                    match answer.status.as_u16() {
                        201 => return Ok(ChunkReply::Done),
                        202 => return Ok(ChunkReply::Partial(answer.json::<PartialReply>()?.received)),
                        409 => {
                            let reply = serde_json::from_str::<DuplicateReply>(&answer.body).ok();
                            return Ok(ChunkReply::Duplicate(reply.and_then(|r| r.url)));
                        }
                        429 => Ok(retry_after.unwrap_or(MAX_RETRY_AFTER)),
                        500..=599 => Err(answer.error()),
                        _ => return Err(answer.error()),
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
                log::warn!("fireshare chunk {} of {} failed, retrying: {}", chunk.part, chunk.total, e.full());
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
            .map_err(|e| AppError::Fireshare(e.to_string().into()))?;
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
        for (name, value) in meta.facts.fields() {
            form = form.text(name, value.into_owned());
        }
        Ok(form.part("blob", blob))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::ClipFacts;
    use super::super::test_server::{message, mock, test_client};
    use super::*;
    use steamreplay_core::highlights::Kind;

    #[test]
    fn completes_a_server_address() {
        for (typed, stored) in [
            ("clips.example.com", "https://clips.example.com"),
            ("  clips.example.com/  ", "https://clips.example.com"),
            ("192.168.1.5:8080", "https://192.168.1.5:8080"),
            ("localhost:8080/fireshare/", "https://localhost:8080/fireshare"),
            ("//clips.example.com", "https://clips.example.com"),
            ("http://192.168.1.5:8080", "http://192.168.1.5:8080"),
            ("http://clips.example.com/fireshare", "http://clips.example.com/fireshare"),
            (" https://clips.example.com// ", "https://clips.example.com"),
            ("HTTPS://Clips.example.com/", "HTTPS://Clips.example.com"),
        ] {
            assert_eq!(normalize_url(typed).unwrap(), stored, "{typed:?}");
        }
        for refused in [
            "",
            "   ",
            "/",
            "https://",
            "http://",
            "https:clips.example.com",
            "ftp://clips.example.com",
            "clips.example.com:99999",
            "clips.example.com:port",
            "my clips.example.com",
        ] {
            let e = normalize_url(refused).unwrap_err();
            assert!(e.to_string().starts_with("Enter the server's address"), "{refused:?}: {e}");
        }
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

    /// The error of an answer with this status and body.
    fn status_error(status: StatusCode, body: &str) -> AppError {
        Answer { status, url: "https://clips.example.com/api/x".into(), body: body.into() }.error()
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
        for told_nothing in ["", r#"{"detail":["x"]}"#, "[1]"] {
            let e = status_error(StatusCode::BAD_REQUEST, told_nothing);
            assert_eq!(message(e), "Fireshare refused the request (400)", "{told_nothing:?}");
        }
        let long = status_error(StatusCode::BAD_GATEWAY, &"x".repeat(5000));
        let details = long.details().unwrap();
        assert!(details.ends_with(&"x".repeat(2000)) && !details.contains(&"x".repeat(2001)), "{details}");
    }

    #[test]
    fn the_address_the_status_and_the_body_are_details() {
        for (status, body, kind, sentence) in [
            (500, r#"{"error":"boom"}"#, "serverError", "Fireshare had an error (500)"),
            (401, "Invalid API token.", "tokenRejected", TOKEN_REJECTED),
            (413, "nginx", "fireshare", "The file is too large for the server (413)"),
            (400, r#"{"error":"No game 9"}"#, "fireshare", "No game 9"),
        ] {
            let e = status_error(StatusCode::from_u16(status).unwrap(), body);
            assert_eq!(
                serde_json::to_value(&e).unwrap(),
                serde_json::json!({
                    "kind": kind, "message": sentence,
                    "details": format!("https://clips.example.com/api/x\nHTTP {status}: {body}")
                })
            );
        }
    }

    /// What nginx answers when a file is over its `client_max_body_size`.
    const PROXY_PAGE: &str = "<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n\
        <center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>";

    #[test]
    fn a_file_too_large_for_the_server_is_said_in_words() {
        for body in [PROXY_PAGE, "", "Request Entity Too Large", r#"{"error":"too big"}"#] {
            assert_eq!(
                message(status_error(StatusCode::PAYLOAD_TOO_LARGE, body)),
                "The file is too large for the server (413)",
                "{body:?}"
            );
        }
    }

    #[test]
    fn a_web_page_is_never_shown() {
        let page = "\u{feff}  <!DOCTYPE html>\n<html lang=\"en\"><head></head><body>Bad gateway</body></html>";
        for (status, body) in [
            (StatusCode::BAD_GATEWAY, page),
            (StatusCode::BAD_REQUEST, page),
            (StatusCode::IM_A_TEAPOT, page),
            (StatusCode::INTERNAL_SERVER_ERROR, PROXY_PAGE),
        ] {
            let m = message(status_error(status, body));
            assert!(m.starts_with("Fireshare ") && m.ends_with(&format!("({})", status.as_u16())), "{m}");
        }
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
            facts: ClipFacts {
                recorder_id: Some(3),
                recorded_at: Some("2026-10-25T01:00:20.250+00:00".into()),
                kind: Some(Kind::Hype),
                reason: Some("Fünf auf einmal".into()),
                quote: Some("  ".into()),
            },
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
            assert_eq!(field(r, "recordedAt"), "2026-10-25T01:00:20.250+00:00");
            assert_eq!(field(r, "kind"), "hype");
            assert_eq!(field(r, "reason"), "Fünf auf einmal");
            assert!(!r.contains("name=\"quote\""), "a blank one is left out");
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
    async fn an_upload_the_proxy_refuses_as_too_large_says_so() {
        let (base, seen) = mock(vec![(200, r#"{"exists":false}"#), (413, "<html>413 nginx</html>")]).await;
        let (_dir, path) = clip();
        let progress: ProgressFn = Arc::new(|_| {});
        let e = test_client(&base)
            .upload(&path, &UploadMeta::default(), &progress, &CancellationToken::new())
            .await
            .unwrap_err();
        assert_eq!(message(e), "The file is too large for the server (413)");
        assert_eq!(seen.lock().unwrap().len(), 2, "not retried");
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
    async fn a_check_tells_a_rejected_token_from_other_failures() {
        let (base, _) =
            mock(vec![(200, r#"{"username":"nico"}"#), (401, "Invalid API token."), (502, "<html></html>")]).await;
        let client = test_client(&base);
        assert_eq!(client.check_token().await.unwrap(), TokenCheck::Connected { user: "nico".into() });
        let rejected = client.check_token().await.unwrap();
        assert!(matches!(&rejected, TokenCheck::Rejected { message } if message.contains("rejected the API token")));
        let failing = client.check_token().await.unwrap_err();
        assert!(
            matches!(&failing, AppError::ServerError(m) if m.text == "Fireshare had an error (502)"),
            "{failing:?}"
        );
    }

    #[tokio::test]
    async fn a_rejected_token_and_a_refusal_are_their_own_error_kinds() {
        let (base, _) = mock(vec![(401, "Invalid API token."), (400, r#"{"error":"No."}"#)]).await;
        let client = test_client(&base);
        assert!(matches!(client.options().await.unwrap_err(), AppError::TokenRejected(_)));
        assert!(matches!(client.options().await.unwrap_err(), AppError::Fireshare(_)));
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
                "tags":[{"id":1,"name":"ace","color":"#f00"},{"id":2,"name":"fail","color":null}],
                "persons":[{"id":3,"name":"Ana"}]}"##,
        )])
        .await;
        let o = test_client(&base).options().await.unwrap();
        assert_eq!(o.default_folder.as_deref(), Some("uploads"));
        assert_eq!(o.games, vec![Game { id: 2, name: "Deadlock".into() }]);
        assert_eq!(o.tags[1], Tag { id: 2, name: "fail".into(), color: None });
        assert_eq!(o.folder_rules, vec![FolderRule { folder: "Deadlock".into(), game_id: 2 }]);
        assert_eq!(o.persons, vec![Person { id: 3, name: "Ana".into() }]);
    }

    #[tokio::test]
    async fn options_without_persons_list_nobody() {
        let (base, _) = mock(vec![(200, r#"{"default_folder":null}"#)]).await;
        assert!(test_client(&base).options().await.unwrap().persons.is_empty());
    }

    #[tokio::test]
    async fn reports_an_unreachable_server() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let e = test_client(&base).check_token().await.unwrap_err();
        assert!(matches!(&e, AppError::Unreachable(m) if m.text == "Fireshare can't be reached"), "{e:?}");
        let details = e.details().unwrap();
        assert!(details.contains(&base) && details.contains("onnect"), "{details}");
    }

    #[tokio::test]
    async fn an_answer_it_cannot_read_is_said_in_words() {
        let (base, _) = mock(vec![(200, "<html>a login page</html>")]).await;
        let e = test_client(&base).options().await.unwrap_err();
        assert_eq!(e.to_string(), UNREADABLE);
        assert!(e.details().unwrap().contains("HTTP 200: <html>a login page"), "{e:?}");
    }

    #[tokio::test]
    async fn an_upload_whose_file_is_gone_says_so() {
        let (_dir, path) = clip();
        std::fs::remove_file(&path).unwrap();
        let progress: ProgressFn = Arc::new(|_| {});
        let (base, _) = mock(vec![]).await;
        let meta = UploadMeta::default();
        let e = test_client(&base).upload(&path, &meta, &progress, &CancellationToken::new()).await.unwrap_err();
        assert_eq!(e.to_string(), "The file is gone, or its drive is not connected");
        assert!(e.details().unwrap().contains("Deadlock_2026.mp4"));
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
        println!("user: {:?}", client.check_token().await.unwrap());
        let options = client.options().await.unwrap();
        println!("options: {options:?}");
        let meta = UploadMeta {
            title: Some("SteamReplay live test".into()),
            game_id: options.games.first().map(|g| g.id),
            tag_ids: options.tags.iter().map(|t| t.id).take(1).collect(),
            ..Default::default()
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
