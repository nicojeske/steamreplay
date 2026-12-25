//! Downloads the video a clip is reviewed with: a file whose second 0 is second 0 of the Transcript.

use std::io::ErrorKind;
use std::path::Path;
use std::time::Duration;

use reqwest::{Method, RequestBuilder, Response, StatusCode, header};
use tokio::io::{AsyncWriteExt, BufWriter};
use tokio_util::sync::CancellationToken;

use super::Client;
use super::client::{Answer, UNREADABLE};
use super::review::clip_error;
use steamreplay_core::error::{AppError, AppResult, Message, error_chain};
use steamreplay_core::media::ffmpeg::ProgressFn;

/// The ending of an unfinished download, beside the video.
const PART: &str = "part";
/// The ending of the note which file of Fireshare's the video or the unfinished download is.
pub const ETAG: &str = "etag";

/// The download fails once nothing has arrived for this long.
const STALLED_AFTER: Duration = Duration::from_secs(60);
/// Instead of the limit other requests have: a long original on a slow line takes its time.
const LONGEST: Duration = Duration::from_secs(24 * 60 * 60);

impl Client {
    /// Downloads the video of the clip `video_id` to `to`, a `.mp4` path, unless Fireshare still has the file
    /// that is there. The video is only there once it is whole: until then it grows beside it as `.part`, and
    /// the next download goes on with that. `.etag` says which file of Fireshare's either is. Two downloads to
    /// the same path must not run at once.
    pub async fn download_review_video(
        &self,
        video_id: &str,
        to: &Path,
        on_progress: &ProgressFn,
        cancel: &CancellationToken,
    ) -> AppResult<()> {
        let mut have = Have::at(to).await;
        let (resp, from, total) = loop {
            let req = have.condition(self.clip_request(Method::GET, video_id, "/review-video")?);
            let resp = self.video_answer(req, cancel).await?;
            match resp.status() {
                StatusCode::NOT_MODIFIED if matches!(have, Have::Whole { .. }) => return Ok(()),
                StatusCode::OK if is_text(&resp) => {
                    return Err(AppError::Fireshare(Answer::read(resp).await?.says(UNREADABLE)));
                }
                StatusCode::OK => {
                    let total = resp.content_length();
                    break (resp, 0, total);
                }
                StatusCode::RANGE_NOT_SATISFIABLE if have.is_complete(&resp) => return finish(to).await,
                StatusCode::PARTIAL_CONTENT | StatusCode::RANGE_NOT_SATISFIABLE if !matches!(have, Have::Nothing) => {
                    if let Some((from, total)) = have.rest_in(&resp) {
                        break (resp, from, Some(total));
                    }
                    log::warn!("the answer doesn't go on with the part of {video_id} that is here; starting over");
                    have = Have::Nothing;
                }
                _ => return Err(clip_error(&Answer::read(resp).await?)),
            }
        };
        if from == 0 {
            start_over(to, etag_of(&resp)).await?;
        }
        let part = to.with_extension(PART);
        receive(resp, &part, from, total, on_progress, cancel).await?;
        finish(to).await
    }

    async fn video_answer(&self, req: RequestBuilder, cancel: &CancellationToken) -> AppResult<Response> {
        tokio::time::timeout(STALLED_AFTER, self.send(req.timeout(LONGEST), cancel))
            .await
            .unwrap_or_else(|_| Err(broke_off("no answer")))
    }
}

/// What an earlier download left, as far as it can be used: `etag` names the file of Fireshare's it is from.
enum Have {
    Nothing,
    Part { len: u64, etag: String },
    Whole { etag: String },
}

impl Have {
    async fn at(to: &Path) -> Self {
        let Ok(etag) = tokio::fs::read_to_string(to.with_extension(ETAG)).await else { return Self::Nothing };
        if tokio::fs::try_exists(to).await.unwrap_or(false) {
            return Self::Whole { etag };
        }
        match tokio::fs::metadata(to.with_extension(PART)).await {
            Ok(m) if m.len() > 0 => Self::Part { len: m.len(), etag },
            _ => Self::Nothing,
        }
    }

    /// Asks only for what is missing. If Fireshare has another file by now, it sends that one whole.
    fn condition(&self, req: RequestBuilder) -> RequestBuilder {
        match self {
            Self::Nothing => req,
            Self::Part { len, etag } => {
                req.header(header::RANGE, format!("bytes={len}-")).header(header::IF_RANGE, etag)
            }
            Self::Whole { etag } => req.header(header::IF_NONE_MATCH, etag),
        }
    }

    /// Whether `resp`, a 416, says that the part that is here is the whole file.
    fn is_complete(&self, resp: &Response) -> bool {
        let Self::Part { len, etag } = self else { return false };
        let size = resp.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()?.strip_prefix("bytes */"));
        size.and_then(|s| s.parse().ok()) == Some(*len) && etag_of(resp).is_none_or(|e| e == etag)
    }

    /// Where the body of `resp` goes on and how long the whole file is, if it is the rest of the part that is here.
    fn rest_in(&self, resp: &Response) -> Option<(u64, u64)> {
        let Self::Part { len, etag } = self else { return None };
        let range = resp.headers().get(header::CONTENT_RANGE)?.to_str().ok()?;
        let (range, total) = range.strip_prefix("bytes ")?.split_once('/')?;
        let from: u64 = range.split_once('-')?.0.parse().ok()?;
        let same_file = etag_of(resp).is_none_or(|e| e == etag);
        (from == *len && same_file).then_some((from, total.parse().ok()?))
    }
}

/// Gives the whole part of `to` its name.
async fn finish(to: &Path) -> AppResult<()> {
    tokio::fs::rename(to.with_extension(PART), to).await.map_err(|e| AppError::io(to.display(), e))
}

fn etag_of(resp: &Response) -> Option<&str> {
    resp.headers().get(header::ETAG)?.to_str().ok()
}

/// A login page or the like, sent with a 200 by something in front of Fireshare.
fn is_text(resp: &Response) -> bool {
    resp.headers().get(header::CONTENT_TYPE).and_then(|t| t.to_str().ok()).is_some_and(|t| t.starts_with("text/"))
}

/// Makes room for a new file. In this order, so that nothing is ever taken for a part of a file it isn't
/// from. Without an `etag` a later download can't tell, and starts over.
async fn start_over(to: &Path, etag: Option<&str>) -> AppResult<()> {
    if let Some(dir) = to.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| AppError::io(dir.display(), e))?;
    }
    let etag_file = to.with_extension(ETAG);
    for old in [to, &to.with_extension(PART), &etag_file] {
        match tokio::fs::remove_file(old).await {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(AppError::io(old.display(), e)),
            _ => {}
        }
    }
    match etag {
        Some(etag) => tokio::fs::write(&etag_file, etag).await.map_err(|e| AppError::io(etag_file.display(), e)),
        None => Ok(()),
    }
}

fn broke_off(why: impl Into<String>) -> AppError {
    AppError::Unreachable(Message::new("The download from Fireshare broke off", why))
}

/// Appends the body of `resp` to `part`, which has `have` bytes already. What has arrived is in the file, whether this succeeds or not.
async fn receive(
    mut resp: Response,
    part: &Path,
    mut have: u64,
    total: Option<u64>,
    on_progress: &ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<()> {
    let failed = |e| AppError::io(part.display(), e);
    let file = tokio::fs::OpenOptions::new().create(true).append(true).open(part).await.map_err(failed)?;
    let mut file = BufWriter::with_capacity(256 * 1024, file);
    let received = loop {
        let next = tokio::select! {
            () = cancel.cancelled() => break Err(AppError::Cancelled),
            next = tokio::time::timeout(STALLED_AFTER, resp.chunk()) => next,
        };
        match next {
            Err(_) => break Err(broke_off("nothing arrived any more")),
            Ok(Err(e)) => break Err(broke_off(error_chain(&e))),
            Ok(Ok(None)) => break Ok(()),
            Ok(Ok(Some(data))) => {
                if let Err(e) = file.write_all(&data).await {
                    break Err(failed(e));
                }
                have += data.len() as u64;
                if let Some(total) = total.filter(|&t| t > 0) {
                    on_progress(have as f64 / total as f64);
                }
            }
        }
    };
    // Nothing may still be on its way into the file when the next download goes on with it.
    file.flush().await.map_err(failed)?;
    received?;
    if total.is_some_and(|t| t != have) {
        return Err(broke_off(format!("{have} of {} bytes arrived", total.unwrap_or_default())));
    }
    file.get_ref().sync_all().await.map_err(failed)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    use super::super::test_server::{After, message, serve_raw, test_client};
    use super::*;

    const V1: &str = "\"v1\"";

    /// A 200 with the whole file `body`, of which only `sent` arrives.
    fn whole(etag: &str, body: &str, sent: &str) -> String {
        let len = body.len();
        format!("HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nETag: {etag}\r\nContent-Length: {len}\r\n\r\n{sent}")
    }

    /// Where the video goes, and what is in its folder.
    struct Folder {
        dir: tempfile::TempDir,
        progress: Arc<Mutex<Vec<f64>>>,
    }

    impl Folder {
        fn new() -> Self {
            Self { dir: tempfile::tempdir().unwrap(), progress: Arc::default() }
        }

        fn video(&self) -> PathBuf {
            self.dir.path().join("downloads/ab12.mp4")
        }

        /// The finished video; `None` while there is none.
        fn finished(&self) -> Option<String> {
            std::fs::read_to_string(self.video()).ok()
        }

        async fn download_until(&self, base: &str, cancel: &CancellationToken) -> AppResult<()> {
            let seen = self.progress.clone();
            let on_progress: ProgressFn = Arc::new(move |f| seen.lock().unwrap().push(f));
            test_client(base).download_review_video("ab12", &self.video(), &on_progress, cancel).await
        }

        async fn download(&self, base: &str) -> AppResult<()> {
            self.download_until(base, &CancellationToken::new()).await
        }
    }

    #[tokio::test]
    async fn downloads_the_whole_video_with_progress() {
        let folder = Folder::new();
        let (base, seen) = serve_raw(vec![(whole(V1, "0123456789", "0123456789"), After::Close)]).await;
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("0123456789"));
        assert_eq!(folder.progress.lock().unwrap().last(), Some(&1.0));
        let request = seen.lock().unwrap()[0].clone();
        assert!(request.starts_with("get /api/clips/ab12/review-video http/1.1\r\n"), "{request}");
        assert!(request.contains("authorization: bearer fsk_test\r\n"), "{request}");
        assert!(!request.contains("range:") && !request.contains("if-none-match"), "{request}");
    }

    #[tokio::test]
    async fn half_a_video_is_no_video() {
        let folder = Folder::new();
        let (base, _) = serve_raw(vec![(whole(V1, "0123456789", "0123"), After::Close)]).await;
        let e = folder.download(&base).await.unwrap_err();
        assert_eq!(message(e), "The download from Fireshare broke off");
        assert_eq!(folder.finished(), None);
        assert_eq!(folder.progress.lock().unwrap().last(), Some(&0.4));
    }

    /// A 206 with `body`, which starts at `from`, of a file of `len` bytes.
    fn rest(etag: &str, from: usize, len: usize, body: &str) -> String {
        let (last, part) = (len - 1, len - from);
        format!(
            "HTTP/1.1 206 X\r\nETag: {etag}\r\nContent-Range: bytes {from}-{last}/{len}\r\nContent-Length: {part}\r\n\r\n{body}"
        )
    }

    #[tokio::test]
    async fn goes_on_where_the_download_stopped() {
        let folder = Folder::new();
        let script = vec![
            (whole(V1, "0123456789", "0123"), After::Close),
            (rest(V1, 4, 10, "45"), After::Close),
            (rest(V1, 6, 10, "6789"), After::Close),
        ];
        let (base, seen) = serve_raw(script).await;
        folder.download(&base).await.unwrap_err();
        folder.download(&base).await.unwrap_err();
        folder.progress.lock().unwrap().clear();
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("0123456789"));
        assert!(folder.progress.lock().unwrap().iter().all(|&f| f > 0.6), "the bar goes on, too");
        let seen = seen.lock().unwrap();
        for (request, from) in [(&seen[1], 4), (&seen[2], 6)] {
            assert!(request.contains(&format!("\r\nrange: bytes={from}-\r\n")), "{request}");
            assert!(request.contains("\r\nif-range: \"v1\"\r\n"), "{request}");
        }
    }

    #[tokio::test]
    async fn starts_over_when_the_file_changed_meanwhile() {
        let folder = Folder::new();
        let script = vec![
            (whole(V1, "0123456789", "0123"), After::Close),
            (whole("\"v2\"", "abcdefgh", "abc"), After::Close),
            (rest("\"v2\"", 3, 8, "defgh"), After::Close),
        ];
        let (base, seen) = serve_raw(script).await;
        folder.download(&base).await.unwrap_err();
        folder.download(&base).await.unwrap_err();
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("abcdefgh"));
        assert!(seen.lock().unwrap()[2].contains("if-range: \"v2\""));
    }

    #[tokio::test]
    async fn starts_over_when_the_rest_does_not_fit_what_is_there() {
        let not_there = "HTTP/1.1 416 X\r\nContent-Range: bytes */2\r\nContent-Length: 0\r\n\r\n".to_owned();
        let other_file =
            "HTTP/1.1 416 X\r\nETag: \"v2\"\r\nContent-Range: bytes */4\r\nContent-Length: 0\r\n\r\n".to_owned();
        for odd in [not_there, other_file, rest(V1, 2, 10, "23456789"), rest("\"v2\"", 4, 10, "efghij")] {
            let folder = Folder::new();
            let script = vec![
                (whole(V1, "0123456789", "0123"), After::Close),
                (odd, After::Close),
                (whole("\"v3\"", "xyz", "xyz"), After::Close),
            ];
            let (base, seen) = serve_raw(script).await;
            folder.download(&base).await.unwrap_err();
            folder.download(&base).await.unwrap();
            assert_eq!(folder.finished().as_deref(), Some("xyz"));
            assert!(!seen.lock().unwrap()[2].contains("range:"));
        }
    }

    /// Every byte arrived, but the part never got its name: the app was closed, or a virus scanner held it.
    #[tokio::test]
    async fn a_part_that_is_the_whole_video_is_not_downloaded_again() {
        for etag in ["", "ETag: \"v1\"\r\n"] {
            let folder = Folder::new();
            std::fs::create_dir_all(folder.video().parent().unwrap()).unwrap();
            std::fs::write(folder.video().with_extension(PART), "0123456789").unwrap();
            std::fs::write(folder.video().with_extension(ETAG), V1).unwrap();
            let complete =
                format!("HTTP/1.1 416 X\r\n{etag}Content-Range: bytes */10\r\nContent-Length: 0\r\n\r\n");
            let (base, seen) = serve_raw(vec![(complete, After::Close)]).await;
            folder.download(&base).await.unwrap();
            assert_eq!(folder.finished().as_deref(), Some("0123456789"));
            assert!(seen.lock().unwrap()[0].contains("range: bytes=10-"));
        }
    }

    #[tokio::test]
    async fn a_video_that_is_there_is_used_again_while_fireshare_has_the_same() {
        let folder = Folder::new();
        let script = vec![
            (whole(V1, "0123456789", "0123456789"), After::Close),
            ("HTTP/1.1 304 X\r\nETag: \"v1\"\r\n\r\n".to_owned(), After::Close),
            (whole("\"v2\"", "abc", "a"), After::Close),
            (rest("\"v2\"", 1, 3, "bc"), After::Close),
        ];
        let (base, seen) = serve_raw(script).await;
        folder.download(&base).await.unwrap();
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("0123456789"));
        assert!(seen.lock().unwrap()[1].contains("if-none-match: \"v1\""));

        folder.download(&base).await.unwrap_err();
        assert_eq!(folder.finished(), None, "the old file isn't Fireshare's any more");
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("abc"));
    }

    #[tokio::test]
    async fn without_an_etag_nothing_is_used_again() {
        let folder = Folder::new();
        let plain = |body: &str, sent: &str| format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{sent}", body.len());
        let script = vec![
            (whole(V1, "0123456789", "0123"), After::Close),
            (plain("abc", "a"), After::Close),
            (plain("abc", "abc"), After::Close),
            (plain("xyz", "xyz"), After::Close),
        ];
        let (base, seen) = serve_raw(script).await;
        folder.download(&base).await.unwrap_err();
        folder.download(&base).await.unwrap_err();
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("abc"));
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("xyz"));
        let seen = seen.lock().unwrap();
        assert!(seen[2..].iter().all(|r| !r.contains("range:") && !r.contains("if-none-match")), "{seen:?}");
    }

    #[tokio::test]
    async fn a_cancelled_download_stops_at_once_and_can_go_on_later() {
        let folder = Folder::new();
        let script = vec![(whole(V1, "0123456789", "0123"), After::Hold), (rest(V1, 4, 10, "456789"), After::Close)];
        let (base, _) = serve_raw(script).await;
        let cancel = CancellationToken::new();
        let stop = async {
            while folder.progress.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            cancel.cancel();
        };
        let (ended, ()) = tokio::join!(folder.download_until(&base, &cancel), stop);
        assert!(matches!(ended, Err(AppError::Cancelled)), "{ended:?}");
        assert_eq!(folder.finished(), None);
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("0123456789"));
    }

    #[tokio::test]
    async fn passes_on_fireshares_refusal_and_keeps_what_is_there() {
        let refusal = |status: u16, body: &str| {
            let len = body.len();
            format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {len}\r\n\r\n{body}")
        };
        let folder = Folder::new();
        let script = vec![
            (whole(V1, "0123456789", "0123"), After::Close),
            (refusal(403, r#"{"error": "Your account may not review this clip."}"#), After::Close),
            (refusal(404, r#"{"error": "There is no video file for this clip."}"#), After::Close),
            (refusal(401, "{}"), After::Close),
            (refusal(502, "<h1>Bad gateway</h1>"), After::Close),
            (rest(V1, 4, 10, "456789"), After::Close),
        ];
        let (base, _) = serve_raw(script).await;
        folder.download(&base).await.unwrap_err();
        assert_eq!(message(folder.download(&base).await.unwrap_err()), "Your account may not review this clip.");
        assert_eq!(message(folder.download(&base).await.unwrap_err()), "There is no video file for this clip.");
        assert!(matches!(folder.download(&base).await, Err(AppError::TokenRejected(_))));
        assert!(matches!(folder.download(&base).await, Err(AppError::ServerError(_))));
        assert_eq!(folder.finished(), None);
        folder.download(&base).await.unwrap();
        assert_eq!(folder.finished().as_deref(), Some("0123456789"));
    }

    #[tokio::test]
    async fn a_web_page_is_no_video() {
        let folder = Folder::new();
        let page = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 12\r\n\r\n<h1>Hi.</h1>".to_owned();
        let (base, _) = serve_raw(vec![(page, After::Close)]).await;
        let e = folder.download(&base).await.unwrap_err();
        assert_eq!(message(e), "Fireshare sent an answer SteamReplay can't read");
        assert_eq!(folder.finished(), None);
    }
}
