//! `steamreplay_testkit::nightcap` for the UI checks: `scripts/ui-nightcap.ts` calls it.
//!
//!   nightcap-fixture make <root>            a `Spec` as JSON on stdin (`{}` for the defaults); prints the folder
//!   nightcap-fixture append <dir> <chunks>  <dir> is the folder `make` printed
//!   nightcap-fixture trim <dir> <chunks>
//!   nightcap-fixture age <dir> <seconds>    makes `session.mpd` that old; `recording`: as if being written for an hour
//!   nightcap-fixture levels <media file> <n> [<seconds>]
//!                                           level of each Track's own tone in its audio stream n (from 0), or in
//!                                           the first seconds of that, as JSON (dBFS)

use std::path::{Path, PathBuf};
use std::time::Duration;

use steamreplay_testkit::nightcap::{self, Recording, Track};

const USAGE: &str = "usage: nightcap-fixture make <root> | append|trim <dir> <chunks> | age <dir> <seconds>|recording | levels <file> <n> [<seconds>]";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let ffmpeg = PathBuf::from("ffmpeg");
    let open = |dir: &str| Recording::open(&ffmpeg, Path::new(dir));
    match args[..] {
        ["make", root] => {
            let spec = serde_json::from_reader(std::io::stdin()).expect("a Spec as JSON on stdin");
            println!("{}", nightcap::make(&ffmpeg, Path::new(root), spec).dir.display());
        }
        ["append", dir, count] => open(dir).append(count.parse().expect(USAGE)),
        ["trim", dir, count] => open(dir).trim(count.parse().expect(USAGE)),
        ["age", dir, "recording"] => open(dir).set_recording(),
        ["age", dir, seconds] => open(dir).set_age(Duration::from_secs_f64(seconds.parse().expect(USAGE))),
        ["levels", file, stream, ref seconds @ ..] => {
            let mut samples = nightcap::stream_samples(&ffmpeg, Path::new(file), stream.parse().expect(USAGE));
            if let [seconds] = seconds {
                samples.truncate(seconds.parse::<usize>().expect(USAGE) * nightcap::SAMPLE_RATE as usize);
            }
            let [game, mic, voice, other] = Track::ALL.map(|t| nightcap::level_db(&samples, t.tone_hz()));
            println!("{}", serde_json::json!({"game": game, "mic": mic, "voice": voice, "other": other}));
        }
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    }
}
