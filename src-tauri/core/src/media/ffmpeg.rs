//! Finding ffmpeg/ffprobe and running them as cancellable child processes.

use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;

use serde::Serialize;
use specta::Type;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, Command};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult, Message};

/// `CREATE_NO_WINDOW`: no console window flashes up for child processes on Windows.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FfmpegSource {
    Settings,
    Bundled,
    Path,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegPaths {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    /// First line of `ffmpeg -version`.
    pub version: String,
    pub source: FfmpegSource,
}

pub type ProgressFn = Arc<dyn Fn(f64) + Send + Sync>;

fn exe(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// Inside an AppImage, `LD_LIBRARY_PATH` points at the bundled libraries. A system ffmpeg that
/// inherits it loads those instead of its own and fails (e.g. an older libmpg123 →
/// "undefined symbol: mpg123_open_handle64"). Returns the variable without any AppImage's
/// entries: `Some(None)` to remove it, `None` to leave it alone (no such entries).
fn host_library_path() -> Option<Option<String>> {
    let current = std::env::var("LD_LIBRARY_PATH").ok()?;
    without_appimage_entries(&current, std::env::var("APPDIR").ok().as_deref())
}

/// `appdir` alone is not enough: after an update the app restarts itself, and the new process
/// inherits the entries of the previous version's mount, which is still there. Those are
/// recognised by the AppImage runtime's folder name, `.mount_<name><random>`.
fn without_appimage_entries(library_path: &str, appdir: Option<&str>) -> Option<Option<String>> {
    let bundled = |entry: &str| {
        let entry = Path::new(entry);
        appdir.is_some_and(|dir| !dir.is_empty() && entry.starts_with(dir))
            || entry.components().any(|c| c.as_os_str().to_string_lossy().starts_with(".mount_"))
    };
    if !library_path.split(':').any(bundled) {
        return None;
    }
    let kept: Vec<&str> = library_path.split(':').filter(|e| !e.is_empty() && !bundled(e)).collect();
    Some(if kept.is_empty() { None } else { Some(kept.join(":")) })
}

/// Makes a program of the system start with its own libraries when the app runs from an AppImage.
pub fn drop_appimage_libraries(c: &mut std::process::Command) {
    match host_library_path() {
        Some(Some(p)) => _ = c.env("LD_LIBRARY_PATH", p),
        Some(None) => _ = c.env_remove("LD_LIBRARY_PATH"),
        None => {}
    }
}

fn std_command(program: &Path) -> std::process::Command {
    let mut c = std::process::Command::new(program);
    drop_appimage_libraries(&mut c);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

fn version_of(ffmpeg: &Path) -> AppResult<String> {
    let out = std_command(ffmpeg)
        .args(["-hide_banner", "-version"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::Ffmpeg(format!("{}: {e}", ffmpeg.display()).into()))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let text = format!("{} -version failed ({})", ffmpeg.display(), out.status);
        return Err(AppError::Ffmpeg(Message::new(text, stderr.trim())));
    }
    Ok(String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or_default().trim().to_owned())
}

impl FfmpegPaths {
    /// Whether this ffmpeg can read an option's value from a file (`-/filter_complex graph.txt`), as it can from
    /// version 7 on. Version 8 has no other way to read a filter graph from a file.
    pub fn reads_options_from_files(&self) -> bool {
        // "ffmpeg version n7.1.1-…" is a release, "ffmpeg version N-118000-g…" a build of the master branch.
        let version = self.version.strip_prefix("ffmpeg version ").unwrap_or_default();
        if version.starts_with("N-") {
            return true;
        }
        let digits: String = version.trim_start_matches('n').chars().take_while(char::is_ascii_digit).collect();
        digits.parse::<u32>().is_ok_and(|major| major >= 7)
    }
}

/// Order: settings override → bundled sidecar next to the executable → `PATH`.
pub fn locate(override_dir: Option<&Path>) -> AppResult<FfmpegPaths> {
    let mut candidates: Vec<(FfmpegSource, PathBuf, PathBuf)> = Vec::new();
    if let Some(dir) = override_dir {
        candidates.push((FfmpegSource::Settings, dir.join(exe("ffmpeg")), dir.join(exe("ffprobe"))));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        candidates.push((FfmpegSource::Bundled, dir.join(exe("ffmpeg")), dir.join(exe("ffprobe"))));
    }
    if let (Ok(f), Ok(p)) = (which::which("ffmpeg"), which::which("ffprobe")) {
        candidates.push((FfmpegSource::Path, f, p));
    }
    let mut tried = Vec::new();
    for (source, ffmpeg, ffprobe) in candidates {
        if !ffmpeg.is_file() || !ffprobe.is_file() {
            tried.push(ffmpeg.display().to_string());
            continue;
        }
        match version_of(&ffmpeg) {
            Ok(version) => return Ok(FfmpegPaths { ffmpeg, ffprobe, version, source }),
            Err(e) => {
                log::warn!("{}", e.full());
                tried.push(ffmpeg.display().to_string());
            }
        }
    }
    Err(AppError::Ffmpeg(
        format!(
            "ffmpeg not found (tried: {}). Install ffmpeg or choose its folder in Settings.",
            if tried.is_empty() { "PATH".to_owned() } else { tried.join(", ") }
        )
        .into(),
    ))
}

fn command(program: &Path) -> Command {
    let mut c = Command::from(std_command(program));
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    c
}

/// `ffmpeg -hide_banner -nostdin -v error`, plus `-progress pipe:2` when `progress` is set
/// (parsed by [`run`]).
pub fn ffmpeg_command(paths: &FfmpegPaths, progress: bool) -> Command {
    let mut c = command(&paths.ffmpeg);
    c.args(["-hide_banner", "-nostdin", "-v", "error"]);
    if progress {
        c.args(["-progress", "pipe:2", "-stats_period", "0.5"]);
    }
    c
}

pub fn ffprobe_command(paths: &FfmpegPaths) -> Command {
    let mut c = command(&paths.ffprobe);
    c.args(["-hide_banner", "-v", "error"]);
    c
}

pub fn spawn(cmd: &mut Command) -> AppResult<Child> {
    cmd.spawn().map_err(|e| AppError::Ffmpeg(format!("could not start {:?}: {e}", cmd.as_std().get_program()).into()))
}

/// Keys that ffmpeg writes with `-progress`. Those lines are not error output.
const PROGRESS_KEYS: &[&str] = &[
    "frame",
    "fps",
    "stream_",
    "bitrate",
    "total_size",
    "out_time_us",
    "out_time_ms",
    "out_time",
    "dup_frames",
    "drop_frames",
    "speed",
    "progress",
];

/// `out_time_us=12345` → `Some(Some(12345))`; another progress line → `Some(None)`;
/// anything else (an error message) → `None`.
pub fn parse_progress_line(line: &str) -> Option<Option<i64>> {
    let (key, value) = line.split_once('=')?;
    if !PROGRESS_KEYS.iter().any(|k| key.starts_with(k)) || key.contains(' ') {
        return None;
    }
    Some(if key == "out_time_us" { value.trim().parse().ok() } else { None })
}

/// Collects stderr. Progress lines are turned into fractions of `duration_s`, the rest is kept
/// for the error message.
pub fn collect_stderr(stderr: ChildStderr, progress: Option<(f64, ProgressFn)>) -> JoinHandle<String> {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut text = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            match parse_progress_line(&line) {
                Some(Some(us)) => {
                    if let Some((duration_s, f)) = &progress
                        && *duration_s > 0.0
                    {
                        f((us as f64 / 1e6 / duration_s).clamp(0.0, 1.0));
                    }
                }
                Some(None) => {}
                None => {
                    text.push_str(&line);
                    text.push('\n');
                }
            }
        }
        text
    })
}

/// Waits for the child unless `cancel` fires first. On cancel the process is killed and reaped,
/// so no zombie is left behind.
pub async fn wait_or_kill(child: &mut Child, cancel: &CancellationToken) -> AppResult<ExitStatus> {
    let status = tokio::select! {
        s = child.wait() => Some(s),
        () = cancel.cancelled() => None,
    };
    match status {
        Some(s) => s.map_err(|e| AppError::Ffmpeg(format!("waiting for ffmpeg: {e}").into())),
        None => {
            let _ = child.kill().await;
            Err(AppError::Cancelled)
        }
    }
}

/// Turns a failed exit status into an error carrying ffmpeg's stderr.
pub async fn check_exit(status: ExitStatus, stderr: JoinHandle<String>, what: &str) -> AppResult<()> {
    if status.success() {
        return Ok(());
    }
    let text = stderr.await.unwrap_or_default();
    Err(AppError::Ffmpeg(Message::new(format!("{what} failed ({status})"), text.trim())))
}

/// Runs a prepared command to completion and returns its stdout.
/// `stdin` is written to the process (write errors are ignored: probes may stop reading early).
/// `progress` is `(duration_s, callback)` for commands made with `ffmpeg_command(_, true)`.
pub async fn run(
    mut cmd: Command,
    stdin: Option<Vec<u8>>,
    progress: Option<(f64, ProgressFn)>,
    cancel: &CancellationToken,
) -> AppResult<Vec<u8>> {
    if stdin.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = spawn(&mut cmd)?;
    if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = w.write_all(&data).await;
        });
    }
    let mut stdout = child.stdout.take().expect("stdout is piped");
    let reader = tokio::spawn(async move {
        let mut buf = Vec::new();
        stdout.read_to_end(&mut buf).await.map(|_| buf)
    });
    let stderr = collect_stderr(child.stderr.take().expect("stderr is piped"), progress);
    let status = wait_or_kill(&mut child, cancel).await?;
    let out = reader
        .await
        .map_err(|e| AppError::Ffmpeg(format!("reading output: {e}").into()))?
        .map_err(|e| AppError::Ffmpeg(format!("reading output: {e}").into()))?;
    check_exit(status, stderr, "ffmpeg").await?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_read_from_files_from_ffmpeg_7_on() {
        let reads = |version: &str| {
            let paths = FfmpegPaths {
                ffmpeg: "ffmpeg".into(),
                ffprobe: "ffprobe".into(),
                version: version.into(),
                source: FfmpegSource::Path,
            };
            paths.reads_options_from_files()
        };
        assert!(reads("ffmpeg version n7.1.1-3-g1234 Copyright (c) 2000-2025"));
        assert!(reads("ffmpeg version 8.0 Copyright"));
        assert!(reads("ffmpeg version N-118000-gabc Copyright"));
        assert!(!reads("ffmpeg version 6.1.1-3ubuntu5 Copyright"));
        assert!(!reads("ffmpeg version 4.4.2 Copyright"));
    }

    #[test]
    fn library_path_drops_the_running_appimage() {
        let path = "/tmp/.mount_SteamRnew/usr/lib/:/tmp/.mount_SteamRnew/lib64/:";
        assert_eq!(without_appimage_entries(path, Some("/tmp/.mount_SteamRnew")), Some(None));
        // Extracted instead of mounted: only APPDIR tells.
        assert_eq!(without_appimage_entries("/opt/app/usr/lib", Some("/opt/app")), Some(None));
    }

    #[test]
    fn library_path_drops_the_version_before_an_update() {
        let path = "/tmp/.mount_SteamRnew/usr/lib/:/tmp/.mount_SteamRold/usr/lib/:/opt/cuda/lib:";
        assert_eq!(
            without_appimage_entries(path, Some("/tmp/.mount_SteamRnew")),
            Some(Some("/opt/cuda/lib".to_owned()))
        );
    }

    #[test]
    fn library_path_of_the_host_stays() {
        assert_eq!(without_appimage_entries("/opt/cuda/lib:/usr/local/lib", None), None);
        assert_eq!(without_appimage_entries("/opt/application/lib", Some("/opt/app")), None);
    }

    #[test]
    fn progress_lines() {
        assert_eq!(parse_progress_line("out_time_us=1500000"), Some(Some(1_500_000)));
        assert_eq!(parse_progress_line("out_time_us=N/A"), Some(None));
        assert_eq!(parse_progress_line("progress=continue"), Some(None));
        assert_eq!(parse_progress_line("stream_0_0_q=-1.0"), Some(None));
        assert_eq!(parse_progress_line("pipe:0: Invalid data found when processing input"), None);
        assert_eq!(parse_progress_line("Error opening output file=x"), None);
    }
}
