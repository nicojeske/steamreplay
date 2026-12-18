//! The local clip file the clip editor plays: `replay://localhost/clip/<n>.mp4` serves the file the
//! editor opened last as number `n`, in ranges, so a plain `<video src>` can seek in it. Only a file
//! SteamReplay uploaded can be opened.

use std::borrow::Cow;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::http::{Request, Response, StatusCode, header};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use super::preview::protocol::parse_range;

/// The most bytes one answer carries; the player asks for the rest.
const MAX_RANGE: u64 = 4 * 1024 * 1024;

/// The open clip: its number and path. A new open replaces it.
static OPEN: Mutex<Option<(u32, PathBuf)>> = Mutex::new(None);

/// Opens `path` for playback and returns its number for [`url_path`].
pub fn open(path: PathBuf) -> u32 {
    let mut open = OPEN.lock().expect("review clip lock");
    let n = open.as_ref().map_or(1, |(n, _)| n.wrapping_add(1));
    *open = Some((n, path));
    n
}

fn path_of(n: u32) -> Option<PathBuf> {
    OPEN.lock().expect("review clip lock").as_ref().filter(|(k, _)| *k == n).map(|(_, p)| p.clone())
}

/// `/clip/<n>.mp4` → `n`.
pub fn parse_path(path: &str) -> Option<u32> {
    path.strip_prefix("/clip/")?.strip_suffix(".mp4")?.parse().ok()
}

fn response(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "video/mp4")
        .header(header::ACCEPT_RANGES, "bytes")
        // The dev server (and the app page on Linux) is another origin than `replay://`.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Length, Content-Range")
}

fn error(status: StatusCode, message: String) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Cow::Owned(message.into_bytes()))
        .expect("valid response")
}

/// The answer to `request` for the open clip number `n`.
pub async fn handle(request: &Request<Vec<u8>>, n: u32) -> Response<Cow<'static, [u8]>> {
    let Some(path) = path_of(n) else {
        return error(StatusCode::NOT_FOUND, format!("clip {n} is not open"));
    };
    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    match read(&path, range).await {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            error(StatusCode::NOT_FOUND, format!("{} not found", path.display()))
        }
        Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, format!("{}: {e}", path.display())),
    }
}

/// The requested range of the file (at most [`MAX_RANGE`] bytes of it), or the whole file when no
/// range was asked for.
async fn read(path: &Path, range: Option<&str>) -> std::io::Result<Response<Cow<'static, [u8]>>> {
    let mut file = tokio::fs::File::open(path).await?;
    let len = file.metadata().await?.len();
    let Some(range) = range else {
        let mut data = Vec::with_capacity(len as usize);
        file.read_to_end(&mut data).await?;
        return Ok(response(StatusCode::OK).body(Cow::Owned(data)).expect("valid response"));
    };
    let Some((start, end)) = usize::try_from(len).ok().and_then(|l| parse_range(range, l)) else {
        return Ok(response(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Cow::Borrowed(&[][..]))
            .expect("valid response"));
    };
    let (start, end) = (start as u64, (end as u64).min(start as u64 + MAX_RANGE - 1));
    file.seek(SeekFrom::Start(start)).await?;
    let mut data = vec![0; (end - start + 1) as usize];
    file.read_exact(&mut data).await?;
    Ok(response(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
        .body(Cow::Owned(data))
        .expect("valid response"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(parse_path("/clip/3.mp4"), Some(3));
        assert_eq!(parse_path("/clip/x.mp4"), None);
        assert_eq!(parse_path("/clip/3.webm"), None);
        assert_eq!(parse_path("/preview/3.mp4"), None);
    }

    #[test]
    fn serves_only_the_clip_opened_last() {
        let a = open(PathBuf::from("a.mp4"));
        let b = open(PathBuf::from("b.mp4"));
        assert_ne!(a, b);
        assert_eq!(path_of(a), None);
        assert_eq!(path_of(b), Some(PathBuf::from("b.mp4")));
    }

    #[tokio::test]
    async fn reads_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        std::fs::write(&path, b"0123456789").unwrap();
        let r = read(&path, Some("bytes=2-4")).await.unwrap();
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 2-4/10");
        assert_eq!(&r.body()[..], b"234");
        let r = read(&path, Some("bytes=7-")).await.unwrap();
        assert_eq!(&r.body()[..], b"789");
        let r = read(&path, None).await.unwrap();
        assert_eq!((r.status(), &r.body()[..]), (StatusCode::OK, &b"0123456789"[..]));
        assert_eq!(read(&path, Some("bytes=20-")).await.unwrap().status(), StatusCode::RANGE_NOT_SATISFIABLE);
    }
}
