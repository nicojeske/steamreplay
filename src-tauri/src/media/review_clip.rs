//! The local clip file the clip editor plays: `replay://localhost/clip/<n>.mp4` serves the file the
//! editor opened last as number `n`, in ranges, so a plain `<video src>` can seek in it. Only a file
//! SteamReplay uploaded, or downloaded to review it, can be opened.
//!
//! Clips keep Steam's video codec (usually HEVC), which not every webview decodes. For those the
//! editor opens the clip's proxy instead: a 720p H.264 copy made with the preview's encoder and kept
//! in the preview cache.

use std::borrow::Cow;
use std::ffi::OsString;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::http::{Request, Response, StatusCode, header};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::sync::CancellationToken;

use super::preview::Backend;
use super::preview::protocol::parse_range;
use super::preview::transcode::temp_name;
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths};
use steamreplay_core::media::pyramid::cache_stem;

/// The proxies' folder in the preview cache. One folder below the cache root, so the cache's size
/// limit and "Clear" count them like preview segments.
const PROXY_DIR: &str = "clips";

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

/// Where the proxy of the clip at `clip` goes in the preview cache at `cache_root`. Named after the
/// clip's path, size and mtime, so a replaced clip file gets a new proxy.
pub fn proxy_path(cache_root: &Path, clip: &Path, len: u64, modified: SystemTime) -> PathBuf {
    let secs = modified.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let key = format!("{}|{len}|{secs}", clip.display());
    cache_root.join(PROXY_DIR).join(format!("{}-720.mp4", cache_stem(&key)))
}

/// What sound a clip has. SteamReplay's own clips have Steam's AAC, which every player knows; a file from
/// Fireshare can have any, also one that doesn't fit in an MP4.
#[derive(Clone, Copy)]
pub enum Sound {
    Aac,
    Any,
}

/// ffmpeg arguments for the proxy of `clip`: the preview's 720p H.264 encode of the whole file, the
/// audio (if any) copied or encoded as `sound` says, and the index at the front, so playback starts
/// before the file is read.
pub fn proxy_args(backend: Backend, clip: &Path, sound: Sound, out: &Path) -> Vec<OsString> {
    let mut a: Vec<OsString> = backend.input_args().iter().map(OsString::from).collect();
    a.extend(["-i".into(), clip.as_os_str().to_owned()]);
    a.extend(["-map", "0:v:0", "-map", "0:a:0?"].map(OsString::from));
    a.extend(backend.encode_args().iter().map(OsString::from));
    a.extend(["-g", "60", "-bf", "0", "-profile:v", "high", "-level", "5.1"].map(OsString::from));
    let sound = match sound {
        Sound::Aac => ["-c:a", "copy"].as_slice(),
        Sound::Any => &["-c:a", "aac", "-b:a", "192k"],
    };
    a.extend(sound.iter().map(OsString::from));
    a.extend(["-movflags", "+faststart", "-f", "mp4", "-y"].map(OsString::from));
    a.push(out.as_os_str().to_owned());
    a
}

/// Why the editor plays the proxy of a file although the player would raise no error for the file itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CopyReason {
    /// Its video or sound shows wrongly: a green picture, or silence.
    Format,
    /// It is too large for the webview, which holds the whole file in memory.
    Size,
}

/// The largest file played as it is, in bytes. On Linux the editor reads it whole into a blob.
pub const LARGEST_AS_IS: u64 = if cfg!(target_os = "linux") { 1_000_000_000 } else { u64::MAX };

/// The sound every player here knows.
const PLAYED_SOUND: [&str; 5] = ["aac", "mp3", "opus", "vorbis", "flac"];

#[derive(serde::Deserialize)]
struct Probed {
    #[serde(default)]
    streams: Vec<Stream>,
}

#[derive(serde::Deserialize)]
struct Stream {
    codec_type: String,
    #[serde(default)]
    codec_name: String,
    #[serde(default)]
    pix_fmt: String,
    #[serde(default)]
    disposition: Disposition,
}

#[derive(Default, serde::Deserialize)]
struct Disposition {
    #[serde(default)]
    attached_pic: u8,
}

/// Whether the streams ffprobe listed include ones the player shows wrongly without an error: H.264 with more
/// than 8 bits, `ProRes`, or sound outside [`PLAYED_SOUND`]. The first of each kind counts, as in the proxy.
fn shows_wrongly(probed: &Probed) -> bool {
    let first = |kind: &str| probed.streams.iter().find(|s| s.codec_type == kind && s.disposition.attached_pic == 0);
    let deep = |pix_fmt: &str| ["p10", "p12", "p14"].iter().any(|bits| pix_fmt.contains(bits));
    first("video").is_some_and(|v| v.codec_name == "prores" || (v.codec_name == "h264" && deep(&v.pix_fmt)))
        || first("audio").is_some_and(|a| !PLAYED_SOUND.contains(&a.codec_name.as_str()))
}

/// Why `file` needs the proxy, if it does: it shows wrongly, or is larger than `largest` bytes.
pub async fn copy_reason(
    paths: &FfmpegPaths,
    file: &Path,
    largest: u64,
    cancel: &CancellationToken,
) -> AppResult<Option<CopyReason>> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt:stream_disposition=attached_pic"])
        .args(["-of", "json"])
        .arg(file);
    let out = ffmpeg::run(cmd, None, None, cancel).await?;
    let probed: Probed = serde_json::from_slice(&out)
        .map_err(|e| AppError::Ffmpeg(format!("streams of {}: {e}", file.display()).into()))?;
    if shows_wrongly(&probed) {
        return Ok(Some(CopyReason::Format));
    }
    let len = tokio::fs::metadata(file).await.map_err(|e| AppError::io(file.display(), e))?.len();
    Ok((len > largest).then_some(CopyReason::Size))
}

/// Makes the proxy of `clip` at `out` with the first of `backends` that works, and returns it.
/// Writes a temp file next to `out` first and renames it when ffmpeg succeeded.
pub async fn make_proxy(
    paths: &FfmpegPaths,
    backends: &[Backend],
    clip: &Path,
    sound: Sound,
    out: &Path,
    cancel: &CancellationToken,
) -> AppResult<Backend> {
    let dir = out.parent().expect("the proxy path has a folder");
    tokio::fs::create_dir_all(dir).await.map_err(|e| AppError::io(dir.display(), e))?;
    let mut last = AppError::Ffmpeg("no encoder to make an H.264 copy with".into());
    for &backend in backends {
        // Not `.mp4`: the cache only counts finished files.
        let part = dir.join(temp_name("proxy.part"));
        let mut cmd = ffmpeg::ffmpeg_command(paths, false);
        cmd.args(proxy_args(backend, clip, sound, &part));
        let result = ffmpeg::run(cmd, None, None, cancel).await;
        if result.is_ok() {
            tokio::fs::rename(&part, out).await.map_err(|e| AppError::io(out.display(), e))?;
            return Ok(backend);
        }
        let _ = tokio::fs::remove_file(&part).await;
        match result {
            Err(AppError::Cancelled) => return Err(AppError::Cancelled),
            Err(e) => {
                log::info!("clip proxy with {backend:?} failed: {}", e.full());
                last = e;
            }
            Ok(_) => unreachable!(),
        }
    }
    Err(last)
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
    fn a_changed_clip_gets_a_new_proxy() {
        let root = Path::new("/cache");
        let clip = Path::new("/clips/a.mp4");
        let t = UNIX_EPOCH + std::time::Duration::from_secs(1_000);
        let p = proxy_path(root, clip, 10, t);
        assert!(p.starts_with("/cache/clips") && p.extension().is_some_and(|e| e == "mp4"), "{}", p.display());
        assert_eq!(p, proxy_path(root, clip, 10, t));
        assert_ne!(p, proxy_path(root, clip, 11, t));
        assert_ne!(p, proxy_path(root, clip, 10, t + std::time::Duration::from_secs(1)));
        assert_ne!(p, proxy_path(root, Path::new("/clips/b.mp4"), 10, t));
    }

    #[test]
    fn the_copy_keeps_its_constant_quality_without_the_previews_bitrate_cap() {
        let encode = |b: Backend| {
            let a = proxy_args(b, Path::new("c.mp4"), Sound::Aac, Path::new("p.part"));
            a.iter().map(|s| s.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
        };
        for b in [Backend::D3d11vaQsv, Backend::Qsv] {
            assert!(encode(b).contains("-c:v h264_qsv -preset veryfast -global_quality 23 -g 60 "), "{b:?}");
        }
        assert!(encode(Backend::Vaapi).contains("-c:v h264_vaapi -qp 22 -g 60 "));
        for b in Backend::candidates() {
            assert!(!encode(*b).contains("-maxrate"), "{b:?}");
        }
    }

    #[test]
    fn proxy_args_per_backend() {
        let joined =
            |a: Vec<OsString>| a.iter().map(|s| s.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ");
        let (clip, out) = (Path::new("c.mp4"), Path::new("p.part"));
        let cuda = joined(proxy_args(Backend::Cuda, clip, Sound::Aac, out));
        assert!(
            cuda.starts_with(
                "-hwaccel cuda -hwaccel_output_format cuda -i c.mp4 -map 0:v:0 -map 0:a:0? -vf scale_cuda"
            ),
            "{cuda}"
        );
        assert!(cuda.ends_with("-c:a copy -movflags +faststart -f mp4 -y p.part"), "{cuda}");
        let sw = joined(proxy_args(Backend::Software, clip, Sound::Aac, out));
        assert!(sw.starts_with("-i c.mp4 -map 0:v:0 -map 0:a:0? -vf scale=-2:720,format=yuv420p -c:v libx264"), "{sw}");
    }

    /// Makes a real proxy when ffmpeg is installed; skips otherwise.
    #[tokio::test]
    async fn makes_an_h264_proxy() {
        let Ok(paths) = ffmpeg::locate(None) else {
            eprintln!("skipped: no ffmpeg");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.mp4");
        let mut cmd = ffmpeg::ffmpeg_command(&paths, false);
        cmd.args(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=1", "-f", "lavfi", "-i"])
            .args(["sine=duration=1", "-c:v", "libx264", "-c:a", "aac", "-shortest", "-y"])
            .arg(&clip);
        if ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.is_err() {
            eprintln!("skipped: this ffmpeg cannot make the test clip");
            return;
        }
        let out = dir.path().join("cache/clips/p.mp4");
        let used =
            make_proxy(&paths, &[Backend::Software], &clip, Sound::Aac, &out, &CancellationToken::new()).await.unwrap();
        assert_eq!(used, Backend::Software);
        assert!(std::fs::metadata(&out).unwrap().len() > 0);
        let leftovers: Vec<_> =
            std::fs::read_dir(out.parent().unwrap()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(leftovers, [std::ffi::OsString::from("p.mp4")]);
    }

    /// A clip from Fireshare can be any file somebody uploaded, whatever our copy of it is called.
    #[tokio::test]
    async fn makes_a_proxy_of_a_file_whose_sound_does_not_fit_in_an_mp4() {
        let Ok(paths) = ffmpeg::locate(None) else {
            eprintln!("skipped: no ffmpeg");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.mp4");
        let mut cmd = ffmpeg::ffmpeg_command(&paths, false);
        cmd.args(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=1", "-f", "lavfi", "-i"])
            .args(["sine=duration=1", "-c:v", "libx264", "-c:a", "wmav2", "-shortest", "-f", "matroska", "-y"])
            .arg(&clip);
        if ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.is_err() {
            eprintln!("skipped: this ffmpeg cannot make the test clip");
            return;
        }
        let (out, cancel) = (dir.path().join("cache/clips/p.mp4"), CancellationToken::new());
        make_proxy(&paths, &[Backend::Software], &clip, Sound::Any, &out, &cancel).await.unwrap();
        let mut probe = ffmpeg::ffprobe_command(&paths);
        probe.args(["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0"]).arg(&out);
        let streams = String::from_utf8(ffmpeg::run(probe, None, None, &cancel).await.unwrap()).unwrap();
        assert_eq!(streams.split_whitespace().collect::<Vec<_>>(), ["h264", "aac"]);
    }

    #[test]
    fn only_what_shows_wrongly_without_an_error_needs_the_copy() {
        let wrongly = |video: &str, pix_fmt: &str, audio: &str| {
            let json = format!(
                r#"{{"streams":[{{"codec_type":"video","codec_name":"{video}","pix_fmt":"{pix_fmt}"}},
                    {{"codec_type":"audio","codec_name":"{audio}"}}]}}"#
            );
            shows_wrongly(&serde_json::from_str(&json).unwrap())
        };
        for (video, pix_fmt) in [
            ("h264", "yuv420p"),
            ("h264", "yuvj420p"),
            ("h264", "yuv444p"),
            ("hevc", "yuv420p10le"),
            ("av1", "yuv420p10le"),
            ("vp9", "yuv420p"),
        ] {
            for audio in ["aac", "opus", "mp3", "vorbis", "flac"] {
                assert!(!wrongly(video, pix_fmt, audio), "{video} {pix_fmt} {audio}");
            }
        }
        assert!(wrongly("h264", "yuv420p10le", "aac"));
        assert!(wrongly("h264", "yuv422p12be", "aac"));
        assert!(wrongly("prores", "yuv422p10le", "aac"));
        for audio in ["ac3", "eac3", "dts", "truehd", "pcm_s16le", "pcm_s24le"] {
            assert!(wrongly("h264", "yuv420p", audio), "{audio}");
        }
        let silent = r#"{"streams":[{"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"}]}"#;
        assert!(!shows_wrongly(&serde_json::from_str(silent).unwrap()), "no sound at all is fine");
    }

    /// Probes real files when ffmpeg is installed; skips otherwise.
    #[tokio::test]
    async fn probes_a_file_for_what_needs_the_copy() {
        let Ok(paths) = ffmpeg::locate(None) else {
            eprintln!("skipped: no ffmpeg");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let make = async |name: &str, sound: &str| {
            let clip = dir.path().join(name);
            let mut cmd = ffmpeg::ffmpeg_command(&paths, false);
            cmd.args(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1", "-f", "lavfi", "-i"])
                .args(["sine=duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", sound, "-shortest", "-y"])
                .arg(&clip);
            ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.is_ok().then_some(clip)
        };
        let (Some(plain), Some(odd)) = (make("plain.mp4", "aac").await, make("odd.mp4", "ac3").await) else {
            eprintln!("skipped: this ffmpeg cannot make the test clips");
            return;
        };
        assert_eq!(copy_reason(&paths, &plain, u64::MAX, &cancel).await.unwrap(), None);
        assert_eq!(copy_reason(&paths, &plain, 1000, &cancel).await.unwrap(), Some(CopyReason::Size));
        assert_eq!(copy_reason(&paths, &odd, 1000, &cancel).await.unwrap(), Some(CopyReason::Format));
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

    /// A Clip with Tracks has the Mix first and the Tracks behind it; the copy has the Mix alone.
    #[tokio::test]
    async fn the_proxy_has_the_first_audio_stream() {
        use steamreplay_testkit::clip_file::{HZ, decoded_hz, five_streams};
        let Ok(paths) = ffmpeg::locate(None) else {
            eprintln!("skipped: no ffmpeg");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("tracks.mp4");
        five_streams(&paths.ffmpeg, &clip, 2.0);
        for sound in [Sound::Aac, Sound::Any] {
            let out = dir.path().join("proxy.mp4");
            make_proxy(&paths, &[Backend::Software], &clip, sound, &out, &CancellationToken::new()).await.unwrap();
            // Without a `-map`, so a second stream would be picked if the copy had one.
            let hz = decoded_hz(&paths.ffmpeg, &out, &[]);
            assert!((hz - f64::from(HZ[0])).abs() < 5.0, "{hz} Hz");
            let mut cmd = ffmpeg::ffprobe_command(&paths);
            cmd.args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0"])
                .arg(&out);
            let streams = ffmpeg::run(cmd, None, None, &CancellationToken::new()).await.unwrap();
            assert_eq!(String::from_utf8_lossy(&streams).lines().count(), 1);
        }
    }
}
