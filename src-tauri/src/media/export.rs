//! Export of a selection: snapshot and join the chunks around it, then re-encode and cut on the exact
//! frames. Each chunk starts with the only keyframe in it, so the whole chunks are decoded.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use chrono::NaiveDateTime;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use super::encoders::{self, AUDIO_KBPS, EncoderChoice, Quality, TRACK_KBPS, VideoCodec};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::highlights::{Segment, moved_segments};
use steamreplay_core::media::chunks::{is_gone, stream_chunk, stream_init};
use steamreplay_core::media::ffmpeg::{self, FfmpegPaths, ProgressFn};
use steamreplay_core::steam::recordings::ChunkInventory;
use steamreplay_core::tracks::{CLIP_STREAM_NAMES, GAME_STREAM, MIC_STREAM, MIX_STREAM, OTHER_STREAM, VOICE_STREAM};

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub id: String,
    /// The offset of the video time that `segments` are in, and the result will be.
    #[specta(type = specta_typescript::Number)]
    pub offset_s: f64,
    /// What to export, at least one segment, in time order and apart from each other. Two or more
    /// are joined into one clip.
    pub segments: Vec<Segment>,
    /// The clip name (M16): the file name ([`clip_file_name`]) and the mp4 title. Blank or
    /// `None`: [`default_file_name`].
    pub name: Option<String>,
    /// Default: the account's export folder.
    pub dir: Option<PathBuf>,
    pub opts: EncodeOpts,
    /// The preset `opts` come from, kept in the Clip ledger.
    pub preset: ExportPreset,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: PathBuf,
    #[specta(type = specta_typescript::Number)]
    pub actual_in_s: f64,
    #[specta(type = specta_typescript::Number)]
    pub actual_out_s: f64,
    /// The segments of that range in the clip, as cut; one unless segments were joined.
    pub segments: Vec<Segment>,
    #[specta(type = specta_typescript::Number)]
    pub size_bytes: u64,
    /// ffmpeg encoder name.
    pub encoder: String,
    /// The hardware encoder failed and the software one made the file.
    pub fell_back: bool,
}

impl ExportResult {
    /// The same clip where times are `by_s` larger.
    pub fn moved(self, by_s: f64) -> Self {
        let whole = Segment { start_s: self.actual_in_s, end_s: self.actual_out_s }.moved(by_s);
        Self {
            actual_in_s: whole.start_s,
            actual_out_s: whole.end_s,
            segments: moved_segments(&self.segments, by_s),
            ..self
        }
    }
}

// Defined in core because the export log stores them.
pub use steamreplay_core::ledger::{EncodeOpts, ExportModeKind, ExportPreset};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPrefs {
    pub preset: ExportPreset,
    pub opts: EncodeOpts,
}

/// The preset and options the next export starts with, from the settings keys `exportMode` and
/// `exportPrecise`. A stored mode `fast` is what the removed Fast mode left: the Export tab stored a
/// preset next to it even when nobody chose one, so that preset does not count.
pub fn starting_prefs(mode: Option<ExportModeKind>, stored: Option<ExportPrefs>) -> ExportPrefs {
    stored
        .filter(|_| mode != Some(ExportModeKind::Fast))
        .unwrap_or(ExportPrefs { preset: ExportPreset::Original, opts: ORIGINAL_OPTS })
}

/// The selection snapped to chunk boundaries.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Snap {
    pub first: u32,
    pub last: u32,
    pub actual_in_s: f64,
    pub actual_out_s: f64,
}

impl Snap {
    pub fn chunks(&self) -> u32 {
        self.last - self.first + 1
    }
}

/// The chunks that cover `[in_s, out_s)` (video time). Always at least one chunk.
pub fn chunk_range(inv: &ChunkInventory, seg_s: f64, in_s: f64, out_s: f64) -> AppResult<Snap> {
    if inv.count == 0 {
        return Err(AppError::NotFound("the recording has no chunks on disk".into()));
    }
    let (a, b) = if in_s <= out_s { (in_s, out_s) } else { (out_s, in_s) };
    let at = |t: f64| inv.first as i64 + t.max(0.0).floor() as i64;
    let first = at(a / seg_s).clamp(inv.first as i64, inv.last as i64) as u32;
    let end = (inv.first as i64 + (b / seg_s).ceil() as i64 - 1).clamp(first as i64, inv.last as i64) as u32;
    if inv.missing.iter().any(|n| (first..=end).contains(n)) {
        return Err(AppError::NotFound("the selection crosses a gap in the recording".into()));
    }
    Ok(Snap {
        first,
        last: end,
        actual_in_s: f64::from(first - inv.first) * seg_s,
        actual_out_s: f64::from(end - inv.first + 1) * seg_s,
    })
}

/// The exact cut inside the snapped chunks.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PreciseRange {
    /// Where the cut starts in the joined file, which begins at `snap.actual_in_s`.
    pub offset_s: f64,
    pub duration_s: f64,
    pub actual_in_s: f64,
    pub actual_out_s: f64,
}

/// `[in_s, out_s]` ordered, clamped to the snapped chunks and at least one frame long.
pub fn precise_range(snap: &Snap, in_s: f64, out_s: f64, frame_s: f64) -> PreciseRange {
    let (lo, hi) = (snap.actual_in_s, snap.actual_out_s);
    let (a, b) = if in_s <= out_s { (in_s, out_s) } else { (out_s, in_s) };
    let (mut a, mut b) = (a.clamp(lo, hi), b.clamp(lo, hi));
    if b - a < frame_s {
        b = (a + frame_s).min(hi);
        a = (b - frame_s).max(lo);
    }
    PreciseRange { offset_s: a - lo, duration_s: b - a, actual_in_s: a, actual_out_s: b }
}

/// The "Original quality" preset: HEVC at the source height and frame rate, no crop, CRF 22. The
/// frontend's `PRESETS.original` reads it from the bindings (`ORIGINAL_OPTS`).
pub const ORIGINAL_OPTS: EncodeOpts = EncodeOpts {
    codec: VideoCodec::Hevc,
    max_height: None,
    fps: None,
    crop_16x9: false,
    target: Quality::Crf { q: 22 },
};

/// What a Clip has for its sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipSound {
    /// One stream, the Mix.
    Mix,
    /// The Mix and the four Tracks, a stream each, named as the contract says ([`CLIP_STREAM_NAMES`]).
    Tracks,
}

impl ClipSound {
    /// The bitrate of all its streams together.
    fn kbps(self) -> u32 {
        match self {
            Self::Mix => AUDIO_KBPS,
            Self::Tracks => TRACK_KBPS * CLIP_STREAM_NAMES.len() as u32,
        }
    }

    /// The streams of a Recording that it is cut from, in the order the Clip has them.
    fn streams(self) -> &'static [u8] {
        match self {
            Self::Mix => &[MIX_STREAM],
            Self::Tracks => &[MIX_STREAM, GAME_STREAM, MIC_STREAM, VOICE_STREAM, OTHER_STREAM],
        }
    }
}

/// How long the crossfade is where the inputs of a joined clip meet, in picture and sound.
pub const CROSSFADE_S: f64 = 0.3;

/// `-vf` of a precise export: optional 16:9 centre crop, downscale (never up) with conversion to
/// limited range, frame rate, pixel format. `src` is the source size from the manifest; without
/// it the same is done with ffmpeg expressions.
pub fn filter_chain(src: Option<(u32, u32)>, opts: &EncodeOpts, pix_fmt: &str) -> String {
    let mut f = Vec::new();
    let max_h = opts.max_height.map(|h| h & !1);
    match src {
        Some((w, h)) => {
            if opts.crop_16x9 && f64::from(w) * 9.0 > f64::from(h) * 16.0 * 1.01 {
                let cw = (u64::from(h) * 16 / 9 / 2 * 2) as u32;
                f.push(format!("crop={cw}:{h}"));
            }
            match max_h {
                Some(m) if m < h => f.push(format!("scale=-2:{m}:out_range=tv")),
                _ => f.push("scale=out_range=tv".to_owned()),
            }
        }
        None => {
            if opts.crop_16x9 {
                f.push("crop='min(iw,trunc(ih*16/9/2)*2)':ih".to_owned());
            }
            match max_h {
                Some(m) => f.push(format!("scale=-2:'min(ih,{m})':out_range=tv")),
                None => f.push("scale=out_range=tv".to_owned()),
            }
        }
    }
    if let Some(fps) = opts.fps {
        f.push(format!("fps={fps}"));
    }
    f.push(format!("format={pix_fmt}"));
    f.join(",")
}

/// Everything after `ffmpeg_command(paths, true)` for a precise export of `v` and `sounds`, the files of its
/// sound's streams, encoded as `enc` says with `choice` into `out`.
pub fn encode_args(
    choice: &EncoderChoice,
    enc: &Encoding,
    range: &PreciseRange,
    title: &str,
    v: &Path,
    sounds: &[PathBuf],
    out: &Path,
) -> AppResult<Vec<OsString>> {
    let encoder = choice.encoder.as_str();
    let mut args: Vec<OsString> = Vec::new();
    let mut push = |xs: &[&str]| args.extend(xs.iter().map(OsString::from));
    if encoder.ends_with("_vaapi") {
        // `hwupload` needs a device; VAAPI is Linux-only and best effort.
        push(&["-vaapi_device", "/dev/dri/renderD128"]);
    }
    if let Some(hw) = choice.hwaccel {
        push(&["-hwaccel", hw]);
    }
    for f in std::iter::once(v).chain(sounds.iter().map(PathBuf::as_path)) {
        args.extend(["-i".into(), f.as_os_str().to_owned()]);
    }
    // After `-i`: an output option, so the cut is frame-accurate.
    args.extend([
        "-ss".into(),
        format!("{:.6}", range.offset_s).into(),
        "-t".into(),
        format!("{:.6}", range.duration_s).into(),
    ]);
    args.extend(["-map", "0:v:0"].map(OsString::from));
    for i in 1..=sounds.len() {
        args.extend(["-map".into(), format!("{i}:a:0").into()]);
    }
    args.push("-vf".into());
    args.push(filter_chain(enc.src, &enc.opts, encoders::pix_fmt(encoder)).into());
    args.extend(["-c:v".into(), encoder.into()]);
    args.extend(
        encoders::rate_args(encoder, enc.opts.target, range.duration_s, enc.sound.kbps())?
            .into_iter()
            .map(OsString::from),
    );
    output_args(&mut args, enc, title, out);
    Ok(args)
}

/// One input of a joined clip: `duration_s` seconds of a file's picture and sound. The picture and the sounds are in
/// the same file for a clip ([`JoinInput::of_file`]), and in different ones for the chunks of a recording, whose
/// timelines can start a little apart.
#[derive(Debug, Clone, PartialEq)]
pub struct JoinInput {
    pub video: PathBuf,
    /// Where the input starts, in seconds from the start of `video`.
    pub video_start_s: f64,
    /// One for each stream of the clip's sound, in its order; as many in every input.
    pub sounds: Vec<JoinSound>,
    pub duration_s: f64,
}

/// One of the sounds of a [`JoinInput`].
#[derive(Debug, Clone, PartialEq)]
pub struct JoinSound {
    pub file: PathBuf,
    /// Which of the audio streams of `file`, counted from 0.
    pub stream: usize,
    /// Where the input starts, in seconds from the start of `file`.
    pub start_s: f64,
}

impl JoinInput {
    /// `duration_s` seconds from `start_s` of the Clip `file`, for a joined clip with `sound`: the first audio
    /// stream, its Mix, and with Tracks the four after it too.
    pub fn of_file(file: &Path, sound: ClipSound, start_s: f64, duration_s: f64) -> Self {
        let sounds =
            (0..sound.streams().len()).map(|stream| JoinSound { file: file.to_owned(), stream, start_s }).collect();
        Self { video: file.to_owned(), video_start_s: start_s, sounds, duration_s }
    }
}

/// Whether each join (between input `i` and input `i + 1`) crossfades: only where both inputs are at
/// least as long as the fade, else it is a cut.
fn fades(inputs: &[JoinInput]) -> Vec<bool> {
    inputs.windows(2).map(|w| w.iter().all(|p| p.duration_s >= CROSSFADE_S)).collect()
}

/// The length of `inputs` joined: their durations less [`CROSSFADE_S`] for each crossfade.
pub fn joined_duration(inputs: &[JoinInput]) -> f64 {
    let fades = fades(inputs).into_iter().filter(|&f| f).count();
    inputs.iter().map(|p| p.duration_s).sum::<f64>() - CROSSFADE_S * fades as f64
}

/// How a clip is encoded: the encoder, the software one to retry with, the preset, the source size for its
/// filter chain, and the sound it gets.
#[derive(Debug, Clone)]
pub struct Encoding {
    pub choice: EncoderChoice,
    pub fallback: Option<EncoderChoice>,
    pub opts: EncodeOpts,
    pub src: Option<(u32, u32)>,
    pub sound: ClipSound,
}

/// Everything after `ffmpeg_command(paths, true)` for `inputs` cut exactly, joined in order with
/// `xfade` and `acrossfade` (or `concat` where an input is too short to fade), encoded as `enc`
/// says with `choice` into `out`. Every input is brought to the constant frame rate `fps` first. Every stream of the sound is cut,
/// padded and crossfaded alike, so they stay in time with each other.
pub fn join_args(
    choice: &EncoderChoice,
    enc: &Encoding,
    fps: u32,
    inputs: &[JoinInput],
    title: &str,
    out: &Path,
) -> AppResult<Vec<OsString>> {
    let encoder = choice.encoder.as_str();
    let mut args: Vec<OsString> = Vec::new();
    if encoder.ends_with("_vaapi") {
        args.extend(["-vaapi_device", "/dev/dri/renderD128"].map(OsString::from));
    }
    // Each file is read once; `-hwaccel` is an input option, so it goes before every video input.
    let mut files: Vec<&PathBuf> = Vec::new();
    for f in inputs.iter().flat_map(|p| std::iter::once(&p.video).chain(p.sounds.iter().map(|s| &s.file))) {
        if !files.contains(&f) {
            files.push(f);
        }
    }
    for f in &files {
        if let Some(hw) = choice.hwaccel.filter(|_| inputs.iter().any(|p| p.video == **f)) {
            args.extend(["-hwaccel", hw].map(OsString::from));
        }
        args.extend(["-i".into(), f.as_os_str().to_owned()]);
    }
    let at = |f: &PathBuf| files.iter().position(|x| *x == f).expect("every file is an input");
    let streams = inputs.first().map_or(0, |p| p.sounds.len());
    let mut graph = Vec::new();
    for (i, p) in inputs.iter().enumerate() {
        let (v, vs, d) = (at(&p.video), p.video_start_s, p.duration_s);
        // One timebase for every input: xfade refuses inputs whose timebases differ, as clips made
        // at different times can have. It also needs a constant frame rate, which `setpts` drops in
        // ffmpeg 7.1 (the build bundled on Windows), so `fps` comes after it, never before.
        graph.push(format!(
            "[{v}:v:0]trim=start={vs:.6}:duration={d:.6},setpts=PTS-STARTPTS,fps={fps},settb=AVTB[v{i}]"
        ));
        // The sound of the last chunk can end before its picture. Padded to the full length, else
        // every later segment's sound would come that much too early.
        for (k, JoinSound { file, stream, start_s }) in p.sounds.iter().enumerate() {
            let file = at(file);
            graph.push(format!(
                "[{file}:a:{stream}]atrim=start={start_s:.6}:duration={d:.6},asetpts=PTS-STARTPTS,\
                 apad=whole_dur={d:.6}[a{i}s{k}]"
            ));
        }
    }
    // What is joined so far ends in these: the picture, and the sounds as `<a>s<stream>`.
    let (mut v, mut a) = ("v0".to_owned(), "a0".to_owned());
    let mut length = inputs.first().map_or(0.0, |p| p.duration_s);
    for (i, (p, fade)) in inputs.iter().skip(1).zip(fades(inputs)).enumerate().map(|(i, x)| (i + 1, x)) {
        if fade {
            let offset = length - CROSSFADE_S;
            graph.push(format!("[{v}][v{i}]xfade=transition=fade:duration={CROSSFADE_S}:offset={offset:.6}[vj{i}]"));
            graph.extend((0..streams).map(|k| format!("[{a}s{k}][a{i}s{k}]acrossfade=d={CROSSFADE_S}[aj{i}s{k}]")));
            length += p.duration_s - CROSSFADE_S;
        } else {
            graph.push(format!("[{v}][v{i}]concat=n=2:v=1:a=0[vj{i}]"));
            graph.extend((0..streams).map(|k| format!("[{a}s{k}][a{i}s{k}]concat=n=2:v=0:a=1[aj{i}s{k}]")));
            length += p.duration_s;
        }
        (v, a) = (format!("vj{i}"), format!("aj{i}"));
    }
    graph.push(format!("[{v}]{}[vout]", filter_chain(enc.src, &enc.opts, encoders::pix_fmt(encoder))));
    args.extend(["-filter_complex".into(), graph.join(";").into()]);
    args.extend(["-map", "[vout]"].map(OsString::from));
    for k in 0..streams {
        args.extend(["-map".into(), format!("[{a}s{k}]").into()]);
    }
    args.extend(["-c:v".into(), encoder.into()]);
    args.extend(
        encoders::rate_args(encoder, enc.opts.target, length, enc.sound.kbps())?.into_iter().map(OsString::from),
    );
    output_args(&mut args, enc, title, out);
    Ok(args)
}

/// The file, in the job folder, that ffmpeg reads the filter graph of a joined clip from.
const GRAPH_FILE: &str = "graph.txt";

/// Windows gives a process at most 32,767 characters of command line, which a joined clip passes at a few dozen
/// segments with everything in it. So the inputs in `dir`, where ffmpeg then runs, are named from there, and with
/// `graph_in_file` the filter graph is read from [`GRAPH_FILE`] there: it is returned for the caller to write.
fn shorten(args: Vec<OsString>, dir: &Path, graph_in_file: bool) -> (Vec<OsString>, Option<OsString>) {
    let mut short: Vec<OsString> = Vec::with_capacity(args.len());
    let mut graph = None;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == "-i" {
            short.push(arg);
            if let Some(file) = args.next() {
                short.push(match Path::new(&file).strip_prefix(dir) {
                    Ok(named) => named.as_os_str().to_owned(),
                    Err(_) => file,
                });
            }
        } else if arg == "-filter_complex" && graph_in_file {
            graph = args.next();
            short.extend(["-/filter_complex", GRAPH_FILE].map(OsString::from));
        } else {
            short.push(arg);
        }
    }
    (short, graph)
}

/// The arguments after the rate control that every precise export ends with.
fn output_args(args: &mut Vec<OsString>, enc: &Encoding, title: &str, out: &Path) {
    if enc.opts.codec == VideoCodec::Hevc {
        args.extend(["-tag:v", "hvc1"].map(OsString::from));
    }
    args.extend(["-color_range", "tv", "-c:a", "aac", "-b:a"].map(OsString::from));
    match enc.sound {
        ClipSound::Mix => args.push(format!("{AUDIO_KBPS}k").into()),
        ClipSound::Tracks => {
            args.push(format!("{TRACK_KBPS}k").into());
            args.extend(["-ar", "48000", "-ac", "2"].map(OsString::from));
            for (i, name) in CLIP_STREAM_NAMES.iter().enumerate() {
                let default = if i == 0 { "default" } else { "0" };
                args.extend([format!("-metadata:s:a:{i}"), format!("handler_name={name}")].map(OsString::from));
                args.extend([format!("-disposition:a:{i}"), default.to_owned()].map(OsString::from));
            }
        }
    }
    args.extend(["-movflags", "+faststart", "-metadata"].map(OsString::from));
    args.push(format!("title={title}").into());
    args.extend(["-f", "mp4", "-y"].map(OsString::from));
    args.push(out.as_os_str().to_owned());
}

pub struct Exported {
    pub size_bytes: u64,
    pub encoder: String,
    pub fell_back: bool,
    /// What the clip got: the Mix where the Tracks that were asked for couldn't all be read.
    pub sound: ClipSound,
}

/// Removes characters Windows does not allow in file names.
pub fn sanitize_name(name: &str) -> String {
    let s: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let s = s.trim().trim_end_matches(['.', ' ']).to_owned();
    if s.is_empty() { "Clip".to_owned() } else { s }
}

/// `<Game>_<YYYY-MM-DD_HH-MM-SS>.mp4`, `at` being the wall-clock time of the in point
/// (`SessionSummary::local_time`).
pub fn default_file_name(game: &str, at: NaiveDateTime) -> String {
    format!("{}_{}.mp4", sanitize_name(game).replace(' ', "_"), at.format("%Y-%m-%d_%H-%M-%S"))
}

/// Longest clip name in characters, well below Windows' MAX_PATH with the folder in front.
pub const MAX_NAME_CHARS: usize = 120;

/// `<name>.mp4` for a clip name: a typed `.mp4` dropped, characters Windows forbids removed,
/// at most [`MAX_NAME_CHARS`], device names (`CON`, `COM1`, …) escaped. Spaces stay.
pub fn clip_file_name(name: &str) -> String {
    let name = name.trim();
    let name = match name.len().checked_sub(4) {
        Some(i) if name.is_char_boundary(i) && name[i..].eq_ignore_ascii_case(".mp4") => &name[..i],
        _ => name,
    };
    let cut: String = sanitize_name(name).chars().take(MAX_NAME_CHARS).collect();
    let mut s = sanitize_name(&cut);
    let upper = s.to_ascii_uppercase();
    let device = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0');
    if device {
        s.push('_');
    }
    format!("{s}.mp4")
}

/// `path`, or `name_2.ext`, `name_3.ext`, … if it exists.
pub fn dedupe(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_owned();
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|i| path.with_file_name(format!("{stem}_{i}{ext}"))).find(|p| !p.exists()).expect("unbounded range")
}

/// `<out>.part.mp4` next to the final file (a rename across volumes fails on Windows).
fn part_path(out: &Path) -> PathBuf {
    let stem = out.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    out.with_file_name(format!("{stem}.part.mp4"))
}

/// Deletes the job folder and the partial output when dropped, so errors and cancels leave nothing.
struct Cleanup {
    job_dir: Option<PathBuf>,
    part: PathBuf,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(dir) = &self.job_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
        let _ = std::fs::remove_file(&self.part);
    }
}

/// Hard link (same filesystem) or copy. A missing source means Steam or Nightcap pruned it.
async fn snapshot_file(src: &Path, dst: &Path) -> AppResult<()> {
    if std::fs::hard_link(src, dst).is_ok() {
        return Ok(());
    }
    match tokio::fs::copy(src, dst).await {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(AppError::NotFound("part of the selection is no longer on disk".into()))
        }
        Err(e) => Err(AppError::io(src.display(), e)),
    }
}

/// Concatenates `inputs` into `out` without holding them in memory.
async fn join_files(inputs: &[PathBuf], out: &Path) -> AppResult<()> {
    let mut w = tokio::fs::File::create(out).await.map_err(|e| AppError::io(out.display(), e))?;
    for p in inputs {
        let mut r = tokio::fs::File::open(p).await.map_err(|e| AppError::io(p.display(), e))?;
        tokio::io::copy(&mut r, &mut w).await.map_err(|e| AppError::io(out.display(), e))?;
    }
    w.flush().await.map_err(|e| AppError::io(out.display(), e))
}

/// Snapshots chunks `snap.first..=snap.last` of `dir` into `job_dir`, joins them, and encodes
/// `range` of them into `out` as `enc` says. Progress: 0..0.5 snapshot,
/// 0.5..1 encode.
#[allow(clippy::too_many_arguments)]
pub async fn export(
    paths: &FfmpegPaths,
    dir: &Path,
    snap: &Snap,
    range: &PreciseRange,
    enc: &Encoding,
    title: &str,
    out: &Path,
    job_dir: &Path,
    progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Exported> {
    let part = part_path(out);
    let _cleanup = Cleanup { job_dir: Some(job_dir.to_owned()), part: part.clone() };
    tokio::fs::create_dir_all(job_dir).await.map_err(|e| AppError::io(job_dir.display(), e))?;
    create_parent(out).await?;
    let first_half = share(&progress, 0.0, 0.5);
    let Joined { video, sounds, sound } =
        snapshot_and_join(paths, dir, snap, enc.sound, job_dir, &first_half, cancel).await?;
    let enc = Encoding { sound, ..enc.clone() };
    let second_half = share(&progress, 0.5, 0.5);
    let args = |c: &EncoderChoice| encode_args(c, &enc, range, title, &video, &sounds, &part);
    let (encoder, fell_back) =
        encode_with_fallback(paths, &enc, args, None, range.duration_s, &part, second_half, cancel).await?;
    finish(&part, out, &progress, encoder, fell_back, enc.sound).await
}

/// Snapshots the chunks around each cut of `dir` into the job folder, then [`join`]s the cuts
/// (each `range` of its own snapped chunks). Progress: 0..0.5 snapshots, 0.5..1 encode.
#[allow(clippy::too_many_arguments)]
pub async fn export_joined(
    paths: &FfmpegPaths,
    dir: &Path,
    cuts: &[(Snap, PreciseRange)],
    enc: &Encoding,
    title: &str,
    out: &Path,
    job_dir: &Path,
    progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Exported> {
    let _cleanup = Cleanup { job_dir: Some(job_dir.to_owned()), part: part_path(out) };
    let mut inputs = Vec::with_capacity(cuts.len());
    let share_s = 0.5 / cuts.len().max(1) as f64;
    let mut enc = enc.clone();
    for (i, (snap, range)) in cuts.iter().enumerate() {
        let into = job_dir.join(format!("input{i}"));
        tokio::fs::create_dir_all(&into).await.map_err(|e| AppError::io(into.display(), e))?;
        let step = share(&progress, i as f64 * share_s, share_s);
        let Joined { video, sounds: files, sound } =
            snapshot_and_join(paths, dir, snap, enc.sound, &into, &step, cancel).await?;
        // A Track that can't be read in one segment is left out of all, and so are the others.
        enc.sound = sound;
        // ffmpeg starts each file at 0, but a recording's audio chunks can start a little before or
        // after its video chunks: the sound of the input's start is that much later in the audio.
        let filmed_s = start_time(paths, &video, cancel).await?;
        let mut sounds = Vec::with_capacity(files.len());
        for file in files {
            let lead_s = filmed_s - start_time(paths, &file, cancel).await?;
            sounds.push(JoinSound { file, stream: 0, start_s: (range.offset_s + lead_s).max(0.0) });
        }
        inputs.push(JoinInput { video, video_start_s: range.offset_s, sounds, duration_s: range.duration_s });
    }
    for input in &mut inputs {
        input.sounds.truncate(enc.sound.streams().len());
    }
    join(paths, &inputs, &enc, title, out, job_dir, share(&progress, 0.5, 0.5), cancel).await
}

/// Writes `inputs` cut exactly and joined in order with a crossfade ([`join_args`]) into `out`,
/// encoded as `enc` says, all at the first input's frame rate; ffmpeg runs in `job_dir`, which is removed when the
/// join ends. A hardware encoder that fails is retried with the software one. Progress covers the joined length. A
/// failed or cancelled join leaves no output file.
#[allow(clippy::too_many_arguments)]
pub async fn join(
    paths: &FfmpegPaths,
    inputs: &[JoinInput],
    enc: &Encoding,
    title: &str,
    out: &Path,
    job_dir: &Path,
    progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Exported> {
    let Some(first) = inputs.first() else {
        return Err(AppError::NotFound("nothing to join".into()));
    };
    let fps = file_fps(paths, &first.video, cancel).await?;
    let part = part_path(out);
    let _cleanup = Cleanup { job_dir: Some(job_dir.to_owned()), part: part.clone() };
    tokio::fs::create_dir_all(job_dir).await.map_err(|e| AppError::io(job_dir.display(), e))?;
    create_parent(out).await?;
    let args = |c: &EncoderChoice| {
        let args = join_args(c, enc, fps, inputs, title, &part)?;
        let (args, graph) = shorten(args, job_dir, paths.reads_options_from_files());
        if let Some(graph) = graph {
            let file = job_dir.join(GRAPH_FILE);
            std::fs::write(&file, graph.as_encoded_bytes()).map_err(|e| AppError::io(file.display(), e))?;
        }
        Ok(args)
    };
    let duration_s = joined_duration(inputs);
    let (encoder, fell_back) =
        encode_with_fallback(paths, enc, args, Some(job_dir), duration_s, &part, progress.clone(), cancel).await?;
    finish(&part, out, &progress, encoder, fell_back, enc.sound).await
}

/// The `start_time` of `file`, in seconds of its own timeline.
async fn start_time(paths: &FfmpegPaths, file: &Path, cancel: &CancellationToken) -> AppResult<f64> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-v", "error", "-show_entries", "format=start_time", "-of", "csv=p=0"]).arg(file);
    let out = ffmpeg::run(cmd, None, None, cancel).await?;
    let text = String::from_utf8_lossy(&out);
    text.trim().parse().map_err(|_| AppError::Ffmpeg(format!("no start time for {}: {text}", file.display()).into()))
}

/// The length of `file` in seconds, as ffprobe reads it from the container.
pub async fn file_duration(paths: &FfmpegPaths, file: &Path, cancel: &CancellationToken) -> AppResult<f64> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]).arg(file);
    let out = ffmpeg::run(cmd, None, None, cancel).await?;
    let text = String::from_utf8_lossy(&out);
    text.trim()
        .parse()
        .ok()
        .filter(|d: &f64| *d > 0.0)
        .ok_or_else(|| AppError::Ffmpeg(format!("no duration for {}: {text}", file.display()).into()))
}

/// The average frame rate of the video of `file`, rounded to a whole number of frames per second.
async fn file_fps(paths: &FfmpegPaths, file: &Path, cancel: &CancellationToken) -> AppResult<u32> {
    let mut cmd = ffmpeg::ffprobe_command(paths);
    cmd.args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "csv=p=0"])
        .arg(file);
    let out = ffmpeg::run(cmd, None, None, cancel).await?;
    let text = String::from_utf8_lossy(&out);
    let (num, den) = text.trim().split_once('/').unwrap_or((text.trim(), "1"));
    match (num.parse::<f64>(), den.parse::<f64>()) {
        (Ok(n), Ok(d)) if n > 0.0 && d > 0.0 => Ok((n / d).round().max(1.0) as u32),
        _ => Err(AppError::Ffmpeg(format!("no frame rate for {}: {text}", file.display()).into())),
    }
}

/// `progress` for a step that makes up `len` of the whole, starting at `from`.
fn share(progress: &ProgressFn, from: f64, len: f64) -> ProgressFn {
    let progress = progress.clone();
    std::sync::Arc::new(move |f| progress(from + f * len))
}

async fn create_parent(out: &Path) -> AppResult<()> {
    match out.parent() {
        Some(parent) => tokio::fs::create_dir_all(parent).await.map_err(|e| AppError::io(parent.display(), e)),
        None => Ok(()),
    }
}

/// Moves the finished `part` to `out` and reports it done.
async fn finish(
    part: &Path,
    out: &Path,
    progress: &ProgressFn,
    encoder: String,
    fell_back: bool,
    sound: ClipSound,
) -> AppResult<Exported> {
    tokio::fs::rename(part, out).await.map_err(|e| AppError::io(out.display(), e))?;
    progress(1.0);
    let size_bytes = tokio::fs::metadata(out).await.map_err(|e| AppError::io(out.display(), e))?.len();
    Ok(Exported { size_bytes, encoder, fell_back, sound })
}

/// The chunks around a cut, joined into one file per stream.
struct Joined {
    video: PathBuf,
    /// One for each stream of `sound`, in its order.
    sounds: Vec<PathBuf>,
    /// The sound that was asked for, or the Mix where one of the Tracks can't be read.
    sound: ClipSound,
}

/// Copies the chunks of the video and of the streams of `sound` into `job_dir` and joins each stream's into one
/// file (progress 0..1). A Track that can't be read is no error: then there is the Mix alone.
async fn snapshot_and_join(
    paths: &FfmpegPaths,
    dir: &Path,
    snap: &Snap,
    sound: ClipSound,
    job_dir: &Path,
    progress: &ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<Joined> {
    // 1. Snapshot, so Steam pruning the buffer mid-export cannot break the join.
    let files = |stream: u8| -> Vec<String> {
        std::iter::once(stream_init(stream)).chain((snap.first..=snap.last).map(|n| stream_chunk(stream, n))).collect()
    };
    let video = files(0);
    let sounds: Vec<Vec<String>> = sound.streams().iter().map(|&stream| files(stream)).collect();
    // The first sound is the Mix.
    let mut unreadable = false;
    let total = video.len() * (1 + sounds.len());
    // Only a Track may be left out: the picture and the Mix, which come first, may not.
    let tracks = (0..).map(|i| i >= 2);
    let streams = std::iter::once(&video).chain(&sounds).zip(tracks).enumerate();
    'streams: for (i, (names, is_track)) in streams {
        for (k, name) in names.iter().enumerate() {
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let from = dir.join(name);
            if let Err(e) = snapshot_file(&from, &job_dir.join(name)).await {
                if !is_track || !is_damaged(&from, &dir.join(&video[k])).await {
                    return Err(e);
                }
                log::warn!("cannot read {}: {}", from.display(), e.full());
                unreadable = true;
                break 'streams;
            }
            progress((i * video.len() + k + 1) as f64 / total as f64);
        }
    }

    // 2. Join init + chunks into one fragmented MP4 per stream.
    let in_job = |names: &[String]| names.iter().map(|n| job_dir.join(n)).collect::<Vec<_>>();
    let v = job_dir.join("v.mp4");
    join_files(&in_job(&video), &v).await?;
    let mut joined = Vec::with_capacity(sounds.len());
    for (i, names) in sounds.iter().enumerate() {
        if i > 0 && unreadable {
            break;
        }
        let a = job_dir.join(if i == 0 { "a.mp4".to_owned() } else { format!("a{i}.mp4") });
        let chunks = in_job(names);
        if let Err(e) = join_files(&chunks, &a).await {
            // A hard link was made without reading the file.
            if i == 0 || can_read_all(&chunks).await {
                return Err(e);
            }
            log::warn!("cannot read a Track: {}", e.full());
            unreadable = true;
            break;
        }
        joined.push(a);
    }
    for name in video.iter().chain(sounds.iter().flatten()) {
        let _ = tokio::fs::remove_file(job_dir.join(name)).await;
    }

    // 3. ffmpeg passes over broken chunks without an error, so a look at what comes out.
    if sound == ClipSound::Tracks && (unreadable || !tracks_play(paths, &joined, cancel).await?) {
        joined.truncate(1);
        progress(1.0);
        return Ok(Joined { video: v, sounds: joined, sound: ClipSound::Mix });
    }
    Ok(Joined { video: v, sounds: joined, sound })
}

/// Whether `file` of a Track, which couldn't be copied, is damaged or missing. Not when the footage was deleted,
/// which `video`, the picture's file of the same time, tells, nor when the copy couldn't be written.
async fn is_damaged(file: &Path, video: &Path) -> bool {
    if !is_gone(file) {
        return !can_read_all(&[file.to_owned()]).await;
    }
    // A whole Recording is deleted file by file, in any order.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    !is_gone(video)
}

async fn can_read_all(files: &[PathBuf]) -> bool {
    for file in files {
        let Ok(mut file) = tokio::fs::File::open(file).await else { return false };
        if tokio::io::copy(&mut file, &mut tokio::io::sink()).await.is_err() {
            return false;
        }
    }
    true
}

/// How much shorter than the Mix a Track may be. Every stream has the same time in a chunk, to within a few AAC
/// frames; a chunk is 3 s.
const TRACK_SHORTER_S: f64 = 0.5;

/// Whether each of the Tracks in `sounds`, the Mix's file and then theirs, plays as long as the Mix. Where a chunk
/// is broken, ffmpeg leaves out its sound, or all that follows, and mostly doesn't call that an error.
async fn tracks_play(paths: &FfmpegPaths, sounds: &[PathBuf], cancel: &CancellationToken) -> AppResult<bool> {
    let mut cmd = ffmpeg::ffmpeg_command(paths, false);
    for file in sounds {
        cmd.arg("-i").arg(file);
    }
    for i in 0..sounds.len() {
        cmd.args(["-map", &format!("{i}:a:0")]);
    }
    // A line for every second of each stream: `stream, dts, pts, duration, size, checksum`, in samples.
    cmd.args(["-af", "aformat=sample_rates=48000,asetnsamples=n=48000:p=0", "-f", "framecrc", "pipe:1"]);
    let out = match ffmpeg::run(cmd, None, None, cancel).await {
        Ok(out) => out,
        // One can't even be opened. If it is the Mix, the export fails on that itself.
        Err(e @ AppError::Ffmpeg(_)) => {
            log::warn!("cannot read the Tracks: {}", e.full());
            return Ok(false);
        }
        Err(e) => return Err(e),
    };
    let mut lengths = vec![0.0; sounds.len()];
    for line in String::from_utf8_lossy(&out).lines().filter(|l| !l.starts_with('#')) {
        let mut fields = line.split(',').map(str::trim);
        let stream = fields.next().and_then(|f| f.parse::<usize>().ok());
        let samples = fields.nth(2).and_then(|f| f.parse::<f64>().ok());
        if let Some((length, samples)) = stream.and_then(|i| lengths.get_mut(i)).zip(samples) {
            *length += samples / 48_000.0;
        }
    }
    let play = lengths.iter().all(|s| *s >= lengths[0] - TRACK_SHORTER_S);
    if !play {
        log::warn!("a Track is broken: the Mix and the Tracks play {lengths:.2?} s");
    }
    Ok(play)
}

/// How many bytes `part` has when that is more than the size limit of `target`.
async fn over_limit(target: Quality, part: &Path) -> AppResult<Option<u64>> {
    let Quality::MaxSizeMb { mb } = target else { return Ok(None) };
    let bytes = tokio::fs::metadata(part).await.map_err(|e| AppError::io(part.display(), e))?.len();
    Ok((bytes > u64::from(mb) * 1_000_000).then_some(bytes))
}

/// Encodes into `part` with the arguments `args` gives for the encoder of `enc`, run in `dir` if given. When that
/// is a hardware encoder and it fails, or makes more than the size limit allows (it doesn't always hold a low
/// bitrate), once more with the software one, whose file then stays whatever its size. Progress is the fraction of
/// `duration_s` written. Returns the encoder that made the file and whether it was the fallback.
#[allow(clippy::too_many_arguments)]
async fn encode_with_fallback(
    paths: &FfmpegPaths,
    enc: &Encoding,
    args: impl Fn(&EncoderChoice) -> AppResult<Vec<OsString>>,
    dir: Option<&Path>,
    duration_s: f64,
    part: &Path,
    progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<(String, bool)> {
    let choice = &enc.choice;
    let first = encode(paths, choice, args(choice)?, dir, duration_s, progress.clone(), cancel).await;
    let Some(sw) = enc.fallback.as_ref().filter(|_| choice.is_hardware()) else {
        return first.map(|()| (choice.encoder.clone(), false));
    };
    let why = match first {
        Ok(()) => match over_limit(enc.opts.target, part).await? {
            Some(bytes) => format!("made {bytes} bytes, over the size limit"),
            None => return Ok((choice.encoder.clone(), false)),
        },
        Err(e @ AppError::Ffmpeg(_)) => format!("failed: {}", e.full()),
        Err(e) => return Err(e),
    };
    log::warn!("{} {why}; retrying with {}", choice.encoder, sw.encoder);
    let _ = tokio::fs::remove_file(part).await;
    progress(0.0);
    encode(paths, sw, args(sw)?, dir, duration_s, progress, cancel).await?;
    Ok((sw.encoder.clone(), true))
}

/// Runs one encode with `choice`.
async fn encode(
    paths: &FfmpegPaths,
    choice: &EncoderChoice,
    args: Vec<OsString>,
    dir: Option<&Path>,
    duration_s: f64,
    progress: ProgressFn,
    cancel: &CancellationToken,
) -> AppResult<()> {
    let mut cmd = ffmpeg::ffmpeg_command(paths, true);
    cmd.args(args).stdout(Stdio::null());
    if let Some(dir) = dir {
        cmd.current_dir(dir);
    }
    let mut child = ffmpeg::spawn(&mut cmd)?;
    let stderr = ffmpeg::collect_stderr(child.stderr.take().expect("stderr is piped"), Some((duration_s, progress)));
    let status = ffmpeg::wait_or_kill(&mut child, cancel).await?;
    ffmpeg::check_exit(status, stderr, &choice.encoder).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The length of the command line Windows would build for ffmpeg with `args`, whose limit is 32,767.
    fn windows_length(args: &[OsString]) -> usize {
        // The program and the arguments every encode starts with.
        let start = 150;
        start + args.iter().map(|a| a.len() + if a.to_string_lossy().contains(' ') { 3 } else { 1 }).sum::<usize>()
    }

    /// The arguments of a joined export with Tracks of `segments` segments, whose files are where they are on
    /// Windows, and the job folder.
    fn long_join(segments: usize) -> (Vec<OsString>, PathBuf) {
        let job = PathBuf::from(
            "/C:/Users/Maximilian Mustermann/AppData/Local/SteamReplay/export/0f8fad5b-d9cb-469f-a165-70867728950e",
        );
        let inputs: Vec<JoinInput> = (0..segments)
            .map(|i| {
                let into = job.join(format!("input{i}"));
                let sounds = (0..5)
                    .map(|k| JoinSound {
                        file: into.join(if k == 0 { "a.mp4".to_owned() } else { format!("a{k}.mp4") }),
                        stream: 0,
                        start_s: 1234.567,
                    })
                    .collect();
                JoinInput { video: into.join("v.mp4"), video_start_s: 1234.567, sounds, duration_s: 12.345 }
            })
            .collect();
        let choice = EncoderChoice { encoder: "hevc_nvenc".into(), hwaccel: Some("d3d11va") };
        let enc = Encoding {
            choice: choice.clone(),
            fallback: None,
            opts: ORIGINAL_OPTS,
            src: None,
            sound: ClipSound::Tracks,
        };
        let out = Path::new("/C:/Users/Maximilian Mustermann/Videos/SteamReplay/A rather long clip name.part.mp4");
        (join_args(&choice, &enc, 60, &inputs, "A rather long clip name", out).unwrap(), job)
    }

    #[test]
    fn a_joined_clip_with_tracks_fits_into_a_windows_command_line() {
        // v0.17.0 had room for about 55 segments of a clip with one sound.
        let (args, job) = long_join(80);
        let (args, graph) = shorten(args, &job, true);
        assert!(windows_length(&args) < 32_767, "{} characters", windows_length(&args));
        // The graph is in its file, and the inputs are named from the job folder, where ffmpeg runs.
        let text: Vec<String> = args.iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(text.windows(2).any(|w| w == ["-/filter_complex", GRAPH_FILE]), "{text:?}");
        assert!(!text.contains(&"-filter_complex".to_owned()));
        let last = Path::new("input79").join("a4.mp4");
        assert!(args.windows(2).any(|w| w[0] == "-i" && w[1] == last.as_os_str()), "{text:?}");
        assert!(graph.unwrap().to_string_lossy().contains("acrossfade"));
    }

    fn inv(first: u32, last: u32, missing: Vec<u32>) -> ChunkInventory {
        let count = last - first + 1 - missing.len() as u32;
        ChunkInventory { first, last, count, missing }
    }

    #[test]
    fn range_snaps_outwards() {
        let i = inv(3418, 4727, vec![]);
        let s = chunk_range(&i, 3.0, 10.0, 40.5).unwrap();
        assert_eq!((s.first, s.last), (3418 + 3, 3418 + 13));
        assert_eq!((s.actual_in_s, s.actual_out_s), (9.0, 42.0));
        // Exactly on boundaries: no extra chunk.
        let s = chunk_range(&i, 3.0, 9.0, 42.0).unwrap();
        assert_eq!((s.actual_in_s, s.actual_out_s), (9.0, 42.0));
    }

    #[test]
    fn range_min_one_chunk_and_swapped() {
        let i = inv(1, 100, vec![]);
        let s = chunk_range(&i, 3.0, 4.0, 4.0).unwrap();
        assert_eq!((s.first, s.last), (2, 2));
        let s = chunk_range(&i, 3.0, 12.0, 6.0).unwrap();
        assert_eq!((s.first, s.last), (3, 4));
    }

    #[test]
    fn range_clamps_to_the_footage() {
        let i = inv(1, 10, vec![]);
        let s = chunk_range(&i, 3.0, -5.0, 1000.0).unwrap();
        assert_eq!((s.first, s.last), (1, 10));
        let s = chunk_range(&i, 3.0, 31.0, 32.0).unwrap();
        assert_eq!((s.first, s.last), (10, 10));
    }

    #[test]
    fn range_rejects_gaps() {
        let i = inv(10, 18, vec![13]);
        assert!(chunk_range(&i, 3.0, 6.0, 15.0).is_err());
        let s = chunk_range(&i, 3.0, 0.0, 9.0).unwrap();
        assert_eq!((s.first, s.last), (10, 12));
        assert!(chunk_range(&ChunkInventory::default(), 3.0, 0.0, 3.0).is_err());
    }

    #[test]
    fn names() {
        assert_eq!(sanitize_name(r#"Half-Life: Alyx <VR>?"#), "Half-Life Alyx VR");
        assert_eq!(sanitize_name("Game..."), "Game");
        assert_eq!(sanitize_name("///"), "Clip");
        let at = "2026-10-15T21:02:21".parse().unwrap();
        assert_eq!(default_file_name("Foo: Bar", at), "Foo_Bar_2026-10-15_21-02-21.mp4");
        assert_eq!(part_path(Path::new("x/a.mp4")), Path::new("x/a.part.mp4"));
    }

    #[test]
    fn clip_file_names() {
        assert_eq!(clip_file_name("Ace on Inferno"), "Ace on Inferno.mp4");
        assert_eq!(clip_file_name("  Ace: 1/2?  "), "Ace 12.mp4");
        assert_eq!(clip_file_name("clip.MP4"), "clip.mp4");
        assert_eq!(clip_file_name("<>|"), "Clip.mp4");
        assert_eq!(clip_file_name("con"), "con_.mp4");
        assert_eq!(clip_file_name("COM1"), "COM1_.mp4");
        assert_eq!(clip_file_name("COM0"), "COM0.mp4");
        assert_eq!(clip_file_name("Grüße 😀"), "Grüße 😀.mp4");
        assert_eq!(clip_file_name("ab.mp4x"), "ab.mp4x.mp4");
        let long = "é".repeat(200);
        assert_eq!(clip_file_name(&long), format!("{}.mp4", "é".repeat(MAX_NAME_CHARS)));
        // A cut that ends on a space or dot is trimmed again.
        assert_eq!(
            clip_file_name(&format!("{} b", "a".repeat(MAX_NAME_CHARS - 1))),
            format!("{}.mp4", "a".repeat(MAX_NAME_CHARS - 1))
        );
    }

    #[test]
    fn dedupes() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.mp4");
        assert_eq!(dedupe(&p), p);
        std::fs::write(&p, b"").unwrap();
        assert_eq!(dedupe(&p), d.path().join("a_2.mp4"));
        std::fs::write(d.path().join("a_2.mp4"), b"").unwrap();
        assert_eq!(dedupe(&p), d.path().join("a_3.mp4"));
    }

    fn snap(first: u32, last: u32, base: u32) -> Snap {
        let s = chunk_range(
            &inv(base, base + 100, vec![]),
            3.0,
            f64::from(first - base) * 3.0,
            f64::from(last - base + 1) * 3.0,
        )
        .unwrap();
        assert_eq!((s.first, s.last), (first, last));
        s
    }

    #[test]
    fn precise_trim_offset() {
        // Session starts at chunk 3418, selection 10.5 → 40.2 s: chunks 3421..=3431 start at 9 s.
        let s = snap(3421, 3431, 3418);
        let r = precise_range(&s, 10.5, 40.2, 1.0 / 60.0);
        assert!((r.offset_s - 1.5).abs() < 1e-9);
        assert!((r.duration_s - 29.7).abs() < 1e-9);
        assert_eq!((r.actual_in_s, r.actual_out_s), (10.5, 40.2));
        // Reversed range is swapped.
        assert_eq!(precise_range(&s, 40.2, 10.5, 1.0 / 60.0), r);
    }

    #[test]
    fn precise_clamps_and_keeps_one_frame() {
        let s = snap(4, 6, 1); // 9 s .. 18 s
        let frame = 1.0 / 60.0;
        // Out point past a dropped live chunk is clamped to the chunks that are there.
        let r = precise_range(&s, 12.0, 25.0, frame);
        assert_eq!((r.actual_in_s, r.actual_out_s), (12.0, 18.0));
        // Empty selection becomes one frame.
        let r = precise_range(&s, 12.0, 12.0, frame);
        assert!((r.duration_s - frame).abs() < 1e-9 && r.offset_s == 3.0);
        // …also at the very end, where it grows backwards.
        let r = precise_range(&s, 18.0, 18.0, frame);
        assert!((r.duration_s - frame).abs() < 1e-9 && (r.actual_out_s - 18.0).abs() < 1e-9);
    }

    fn opts(max_height: Option<u32>, fps: Option<u32>, crop: bool) -> EncodeOpts {
        EncodeOpts { codec: VideoCodec::H264, max_height, fps, crop_16x9: crop, target: Quality::MaxSizeMb { mb: 10 } }
    }

    #[test]
    fn filter_chains() {
        let wide = Some((5120, 1440));
        assert_eq!(
            filter_chain(wide, &opts(None, None, true), "yuv420p"),
            "crop=2560:1440,scale=out_range=tv,format=yuv420p"
        );
        assert_eq!(
            filter_chain(wide, &opts(Some(720), Some(60), true), "yuv420p"),
            "crop=2560:1440,scale=-2:720:out_range=tv,fps=60,format=yuv420p"
        );
        assert_eq!(
            filter_chain(wide, &opts(Some(1080), None, false), "nv12"),
            "scale=-2:1080:out_range=tv,format=nv12"
        );
        // Never upscales; odd heights are rounded down to even.
        let hd = Some((1920, 1080));
        assert_eq!(filter_chain(hd, &opts(Some(1440), None, true), "yuv420p"), "scale=out_range=tv,format=yuv420p");
        assert_eq!(
            filter_chain(hd, &opts(Some(719), None, false), "yuv420p"),
            "scale=-2:718:out_range=tv,format=yuv420p"
        );
        // Slightly wider than 16:9 (within 1 %): no crop. Crop widths are even.
        assert_eq!(
            filter_chain(Some((1930, 1080)), &opts(None, None, true), "yuv420p"),
            "scale=out_range=tv,format=yuv420p"
        );
        assert!(filter_chain(Some((3440, 1441)), &opts(None, None, true), "yuv420p").starts_with("crop=2560:1441,"));
        // Unknown size: expressions.
        assert_eq!(
            filter_chain(None, &opts(Some(720), None, true), "yuv420p"),
            "crop='min(iw,trunc(ih*16/9/2)*2)':ih,scale=-2:'min(ih,720)':out_range=tv,format=yuv420p"
        );
    }

    #[test]
    fn encode_command() {
        let choice = EncoderChoice { encoder: "hevc_nvenc".into(), hwaccel: Some("cuda") };
        let encoding =
            |opts, src| Encoding { choice: choice.clone(), fallback: None, opts, src, sound: ClipSound::Mix };
        let mut o = opts(None, None, false);
        o.codec = VideoCodec::Hevc;
        o.target = Quality::Crf { q: 22 };
        let r = PreciseRange { offset_s: 1.5, duration_s: 2.7, actual_in_s: 10.5, actual_out_s: 13.2 };
        let a = encode_args(
            &choice,
            &encoding(o, Some((2560, 1440))),
            &r,
            "T",
            Path::new("v.mp4"),
            &["a.mp4".into()],
            Path::new("o.mp4"),
        )
        .unwrap();
        let j = a.iter().map(|s| s.to_string_lossy()).collect::<Vec<_>>().join(" ");
        assert!(j.starts_with("-hwaccel cuda -i v.mp4 -i a.mp4 -ss 1.500000 -t 2.700000 -map 0:v:0 -map 1:a:0"), "{j}");
        assert!(
            j.contains(
                "-vf scale=out_range=tv,format=yuv420p -c:v hevc_nvenc -rc vbr -cq 22 -b:v 0 -preset p5 -tag:v hvc1"
            ),
            "{j}"
        );
        assert!(j.ends_with("-c:a aac -b:a 160k -movflags +faststart -metadata title=T -f mp4 -y o.mp4"), "{j}");
        // Too little bitrate fails before ffmpeg runs.
        o.target = Quality::MaxSizeMb { mb: 1 };
        let long = PreciseRange { duration_s: 600.0, ..r };
        let too_long =
            encode_args(&choice, &encoding(o, None), &long, "T", Path::new("v"), &["a".into()], Path::new("o"));
        assert!(too_long.is_err());
        let vaapi = EncoderChoice { encoder: "h264_vaapi".into(), hwaccel: Some("vaapi") };
        let j = encode_args(
            &vaapi,
            &encoding(opts(None, None, false), None),
            &r,
            "T",
            Path::new("v"),
            &["a".into()],
            Path::new("o"),
        )
        .unwrap();
        assert_eq!(j[..4], ["-vaapi_device", "/dev/dri/renderD128", "-hwaccel", "vaapi"].map(OsString::from));
    }

    #[test]
    fn with_nothing_stored_exports_start_with_original_quality() {
        let got = starting_prefs(None, None);
        assert_eq!((got.preset, got.opts), (ExportPreset::Original, ORIGINAL_OPTS));
    }

    /// The Export tab stored Discord next to `fast` even when nobody chose it.
    #[test]
    fn after_fast_mode_the_stored_preset_does_not_count() {
        let discord = ExportPrefs { preset: ExportPreset::Discord, opts: opts(Some(720), Some(60), false) };
        let got = starting_prefs(Some(ExportModeKind::Fast), Some(discord));
        assert_eq!((got.preset, got.opts), (ExportPreset::Original, ORIGINAL_OPTS));
    }

    #[test]
    fn a_stored_preset_is_kept() {
        let discord = ExportPrefs { preset: ExportPreset::Discord, opts: opts(Some(720), Some(60), false) };
        assert_eq!(starting_prefs(Some(ExportModeKind::Precise), Some(discord)), discord);
        // Without a mode: picked since Fast went, or in the settings before any export.
        assert_eq!(starting_prefs(None, Some(discord)), discord);
    }

    #[test]
    fn prefs_serde() {
        let json = r#"{"preset":"discord","opts":{"codec":"h264","maxHeight":720,"fps":60,"crop16x9":false,"target":{"kind":"maxSizeMb","mb":10}}}"#;
        let prefs: ExportPrefs = serde_json::from_str(json).unwrap();
        assert_eq!(prefs, ExportPrefs { preset: ExportPreset::Discord, opts: opts(Some(720), Some(60), false) });
        assert_eq!(serde_json::to_string(&prefs).unwrap(), json);
    }

    /// A highlight clip starts and ends on the saved range (within a frame), not on chunk bounds.
    /// Needs ffmpeg/ffprobe on PATH and a real bg folder with at least 3 chunks:
    /// `STEAMREPLAY_SESSION_DIR=<…/video/bg_…> cargo test highlight_clip_session -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn highlight_clip_session() {
        let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
            eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
            return;
        };
        let dir = PathBuf::from(dir);
        let (inv, _) = steamreplay_core::steam::recordings::inventory(&dir).unwrap();
        let paths = ffmpeg::locate(None).unwrap();
        let cancel = CancellationToken::new();
        let caps = encoders::Capabilities::probe(&paths, &cancel).await;
        // Trimmed by about a second on each edge of a 3-chunk suggestion.
        let (in_s, out_s) = (1.0, 8.0);
        let snap = chunk_range(&inv, 3.0, in_s, out_s).unwrap();
        let sw = encoders::software(VideoCodec::Hevc, &caps).unwrap();
        let range = precise_range(&snap, in_s, out_s, 1.0 / 60.0);
        let enc = Encoding { choice: sw, fallback: None, opts: ORIGINAL_OPTS, src: None, sound: ClipSound::Mix };
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("clip.mp4");
        export(
            &paths,
            &dir,
            &snap,
            &range,
            &enc,
            "t",
            &out,
            &tmp.path().join("job"),
            std::sync::Arc::new(|_| {}),
            &cancel,
        )
        .await
        .unwrap();
        let mut cmd = ffmpeg::ffprobe_command(&paths);
        cmd.args(["-select_streams", "v:0", "-show_entries", "stream=codec_name:format=duration", "-of", "csv=p=0"])
            .arg(&out);
        let text = String::from_utf8(ffmpeg::run(cmd, None, None, &cancel).await.unwrap()).unwrap();
        let mut lines = text.lines();
        assert_eq!(lines.next().unwrap(), "hevc");
        let duration: f64 = lines.next().unwrap().trim().parse().unwrap();
        assert!((duration - (out_s - in_s)).abs() <= 1.0 / 60.0 + 0.03, "duration {duration}");
    }

    /// Needs ffmpeg/ffprobe on PATH and a real bg folder with at least 3 chunks:
    /// `STEAMREPLAY_SESSION_DIR=<…/video/bg_…> cargo test precise_export_session -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn precise_export_session() {
        let Ok(dir) = std::env::var("STEAMREPLAY_SESSION_DIR") else {
            eprintln!("STEAMREPLAY_SESSION_DIR not set, skipping");
            return;
        };
        let dir = PathBuf::from(dir);
        let (inv, _) = steamreplay_core::steam::recordings::inventory(&dir).unwrap();
        let paths = ffmpeg::locate(None).unwrap();
        let cancel = CancellationToken::new();
        let caps = encoders::Capabilities::probe(&paths, &cancel).await;
        let mpd = std::fs::read_to_string(dir.join("session.mpd"))
            .ok()
            .and_then(|x| steamreplay_core::steam::mpd::parse_mpd(&x).ok());
        let src = mpd.as_ref().and_then(|m| m.video.width.zip(m.video.height));
        let (in_s, out_s) = (1.5, 4.2);
        let snap = chunk_range(&inv, 3.0, in_s, out_s).unwrap();
        let o = opts(Some(720), None, false);
        let range = precise_range(&snap, in_s, out_s, 1.0 / 60.0);
        let mut choices = vec![encoders::software(VideoCodec::H264, &caps).unwrap()];
        if let Some(hw) =
            encoders::choose(crate::media::preview::Backend::Cuda, VideoCodec::H264, &caps).filter(|c| c.is_hardware())
        {
            choices.push(hw);
        }
        // A hardware encoder that fails must fall back to software.
        choices.push(EncoderChoice { encoder: "h264_broken_nvenc".into(), hwaccel: None });
        for choice in choices {
            let tmp = tempfile::tempdir().unwrap();
            let out = tmp.path().join("out.mp4");
            let job = tmp.path().join("job");
            let enc = Encoding {
                choice: choice.clone(),
                fallback: encoders::software(VideoCodec::H264, &caps),
                opts: o,
                src,
                sound: ClipSound::Mix,
            };
            let started = std::time::Instant::now();
            let done =
                export(&paths, &dir, &snap, &range, &enc, "test", &out, &job, std::sync::Arc::new(|_| {}), &cancel)
                    .await
                    .unwrap();
            eprintln!(
                "{}: {} bytes in {:?}, fell back: {}",
                done.encoder,
                done.size_bytes,
                started.elapsed(),
                done.fell_back
            );
            assert_eq!(done.fell_back, choice.encoder == "h264_broken_nvenc");
            assert!(!job.exists());
            assert!(!part_path(&out).exists());

            let mut cmd = ffmpeg::ffprobe_command(&paths);
            cmd.args(["-show_entries", "stream=codec_name,height,color_range:format=duration", "-of", "csv=p=0"])
                .arg(&out);
            let text = String::from_utf8(ffmpeg::run(cmd, None, None, &cancel).await.unwrap()).unwrap();
            eprintln!("{text}");
            let mut lines = text.lines();
            assert_eq!(lines.next().unwrap(), "h264,720,tv");
            assert!(lines.next().unwrap().starts_with("aac"));
            let duration: f64 = lines.next().unwrap().trim().parse().unwrap();
            assert!((duration - (out_s - in_s)).abs() <= 1.0 / 60.0 + 0.03, "duration {duration}");
        }
    }
}
