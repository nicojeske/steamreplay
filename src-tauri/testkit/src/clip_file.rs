//! A Clip file with several sounds, for the tests of what reads only the first one (the Mix).

use std::path::Path;
use std::process::Command;

/// The tone of each audio stream of [`five_streams`] in Hz, in stream order.
pub const HZ: [u32; 5] = [400, 1000, 1600, 2200, 2800];

/// How loud the first tone of [`five_streams`] is (its peak); the others are a fifth of it.
pub const FIRST_PEAK: f64 = 0.5;

/// Makes an MP4 of `seconds` at `out`: a small black video and five AAC streams, a tone each. The first is not the
/// one ffmpeg picks without being told: it is mono, and the third is stereo and marked default.
pub fn five_streams(ffmpeg: &Path, out: &Path, seconds: f64) {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi"])
        .args(["-i", &format!("color=c=black:size=64x64:rate=10:duration={seconds}")]);
    for (i, hz) in HZ.into_iter().enumerate() {
        let peak = if i == 0 { FIRST_PEAK } else { FIRST_PEAK / 5.0 };
        cmd.args(["-f", "lavfi", "-i", &format!("aevalsrc={peak}*sin(2*PI*{hz}*t):s=48000:d={seconds}")]);
    }
    cmd.args(["-map", "0:v"]);
    for i in 1..=HZ.len() {
        cmd.args(["-map", &format!("{i}:a")]);
    }
    cmd.args(["-c:v", "libx264", "-c:a", "aac", "-ac", "2", "-ac:a:0", "1"])
        .args(["-disposition:a:0", "0", "-disposition:a:2", "default", "-y"])
        .arg(out);
    let status = cmd.status().unwrap_or_else(|e| panic!("cannot start {}: {e}", ffmpeg.display()));
    assert!(status.success(), "ffmpeg could not make the clip");
}

/// An audio stream of a file by [`with_streams`].
#[derive(Debug, Clone, Copy)]
pub struct Stream {
    /// The handler name; ffmpeg writes its own without one.
    pub name: Option<&'static str>,
    /// ffmpeg's encoder.
    pub codec: &'static str,
    pub default: bool,
}

/// The audio streams of a Clip with Tracks, as Fireshare's ADR 0003 has them.
pub const TRACK_STREAMS: [Stream; 5] = {
    const fn aac(name: &'static str, default: bool) -> Stream {
        Stream { name: Some(name), codec: "aac", default }
    }
    [aac("Mix", true), aac("Game", false), aac("Mic", false), aac("Voice", false), aac("Other", false)]
};

/// Makes an MP4 of `seconds` at `out`: a small black video and `streams`, the first with the first tone of [`HZ`]
/// and so on.
pub fn with_streams(ffmpeg: &Path, out: &Path, seconds: f64, streams: &[Stream]) {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi"])
        .args(["-i", &format!("color=c=black:size=64x64:rate=10:duration={seconds}")]);
    for hz in &HZ[..streams.len()] {
        cmd.args(["-f", "lavfi", "-i", &format!("aevalsrc={FIRST_PEAK}*sin(2*PI*{hz}*t):s=48000:d={seconds}")]);
    }
    cmd.args(["-map", "0:v", "-c:v", "libx264"]);
    for (i, stream) in streams.iter().enumerate() {
        let default = if stream.default { "default" } else { "0" };
        cmd.args(["-map", &format!("{}:a", i + 1), &format!("-c:a:{i}"), stream.codec])
            .args([&format!("-disposition:a:{i}"), default]);
        if let Some(name) = stream.name {
            cmd.args([&format!("-metadata:s:a:{i}"), &format!("handler_name={name}")]);
        }
    }
    let status = cmd.args(["-ac", "2", "-y"]).arg(out).status();
    let status = status.unwrap_or_else(|e| panic!("cannot start {}: {e}", ffmpeg.display()));
    assert!(status.success(), "ffmpeg could not make the clip");
}

/// The frequency of a tone in mono samples at `rate`, from how often it crosses zero upwards.
pub fn tone_hz(samples: &[i16], rate: u32) -> f64 {
    let crossings = samples.windows(2).filter(|w| w[0] < 0 && w[1] >= 0).count();
    crossings as f64 * f64::from(rate) / samples.len() as f64
}

/// The tone of the sound ffmpeg decodes from `file` with `args` between input and output, such as `-map 0:a:0`;
/// without any, from the stream it picks itself.
pub fn decoded_hz(ffmpeg: &Path, file: &Path, args: &[&str]) -> f64 {
    let out = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-i"])
        .arg(file)
        .args(args)
        .args(["-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"])
        .output()
        .unwrap_or_else(|e| panic!("cannot start {}: {e}", ffmpeg.display()));
    assert!(out.status.success(), "ffmpeg: {}", String::from_utf8_lossy(&out.stderr));
    let samples: Vec<i16> = out.stdout.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
    tone_hz(&samples, 48000)
}
