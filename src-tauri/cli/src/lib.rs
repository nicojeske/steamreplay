//! `steamreplay-cli`: SteamReplay as JSON on the command line, for Claude Code. Works with the app closed.
//!
//! Contract shared by every command:
//! - the result is JSON on stdout (`highlights list --lines` prints text lines), exit code 0, nothing on stderr (unless `--verbose`);
//! - an error is `{kind, message}` JSON on stderr with exit code 1, `kind` being a core error kind
//!   or `invalid` (input that was understood but is not acceptable);
//! - an argument mistake is the same shape with kind `usage` and exit code 2.
//!
//! [`run`] is the whole program; `main` only wires the real process into it.
//!
//! Adding a command: a variant on [`Command`] (or a subcommand enum) with its flags, a module
//! under `commands/` that returns `Result<impl Serialize, CliError>`, and one match arm in
//! [`run`]. Its tests go in `tests/<command>.rs` through `run` only (see `tests/common/mod.rs`).
//! A new error kind for bad input belongs in [`CliError`]: a new core `AppErrorKind` variant
//! changes the app's `bindings.ts`.

mod commands;

use std::ffi::OsString;
use std::io::Read;
use std::path::PathBuf;

use chrono::{DateTime, FixedOffset, Timelike};
use clap::{Parser, Subcommand};
use serde::Serialize;
use steamreplay_core::app;
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::steam::zone::{self, Zone};
use steamreplay_core::steam::{locate, nightcap};

/// Everything the CLI takes from the machine besides its arguments and stdin.
/// Tests build their own; `main` uses [`Env::from_system`].
#[derive(Debug, Clone)]
pub struct Env {
    /// The app's data folder (settings, labels, highlights).
    pub data_dir: PathBuf,
    /// The app's cache root (waveform, laughter, sounds, preview, export).
    pub cache_root: PathBuf,
    /// Steam install folders to look in, not checked for existence.
    pub steam_candidates: Vec<PathBuf>,
    /// Nightcap's pointer file, not checked for existence.
    pub nightcap_pointer: Option<PathBuf>,
    /// The current local time.
    pub now: DateTime<FixedOffset>,
    /// The time zone recording times are shown in.
    pub zone: Zone,
    /// How long one Speaker-guess request to Fireshare may take.
    pub fireshare_timeout: std::time::Duration,
}

impl Env {
    /// The real folders, Steam roots and clock, the same ones the app uses.
    pub fn from_system() -> AppResult<Self> {
        Ok(Self {
            data_dir: app::data_dir()?,
            cache_root: app::cache_root()?,
            steam_candidates: locate::candidate_roots(),
            nightcap_pointer: nightcap::pointer_file(),
            now: millis(chrono::Local::now().fixed_offset()),
            zone: zone::this_pc,
            fireshare_timeout: steamreplay_core::speakers::DEFAULT_TIMEOUT,
        })
    }
}

/// What the process prints and exits with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Parser)]
#[command(name = "steamreplay-cli", version, about = "SteamReplay's recordings and highlights as JSON")]
struct Cli {
    /// Log what the CLI does to stderr.
    #[arg(short, long, global = true)]
    verbose: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Where the CLI finds the data folder, cache, settings, recordings, ffmpeg and the laughter model.
    Info,
    /// The recordings the app would show, newest first, with their gathered state.
    Recordings(commands::RecordingsArgs),
    /// Warms a recording up: caches its waveform, sounds (laughter, shout, crash), transcript and Speaker guesses from Fireshare, skipping what is cached.
    Analyze {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// Worker threads for the laughter model and the transcription (default: cores minus 2, at most 8).
        #[arg(long)]
        threads: Option<usize>,
        /// Fetch the Speaker guesses from Fireshare again, ignoring the cached ones (other steps keep their caches).
        #[arg(long)]
        refetch_speakers: bool,
    },
    /// A recording's transcript (words with times), made and cached when missing; optionally only the part overlapping a range.
    Transcript {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// Range start from the recording's start: seconds, m:ss or h:mm:ss (default: 0).
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        from: Option<f64>,
        /// Range end from the recording's start: seconds, m:ss or h:mm:ss (default: the end).
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        to: Option<f64>,
        /// Worker threads (default: cores minus 2, at most 8).
        #[arg(long)]
        threads: Option<usize>,
    },
    /// Writes a recording as context pages (30-min text files for Claude to read) and lists them. Transcribes first when needed.
    Context {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// Rewrite and list only this page (from 1).
        #[arg(long)]
        page: Option<usize>,
        /// Worker threads for the transcription (default: cores minus 2, at most 8).
        #[arg(long)]
        threads: Option<usize>,
    },
    /// Per-second laugh, shout, crash, loudness and talk values of a stretch (at most 600 s), raw and as percentile.
    Scores {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// Range start from the recording's start: seconds, m:ss or h:mm:ss.
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        from: f64,
        /// Range end from the recording's start: seconds, m:ss or h:mm:ss.
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        to: f64,
        /// Worker threads for any missing cache (default: cores minus 2, at most 8).
        #[arg(long)]
        threads: Option<usize>,
        /// The `offsetS` of the `context` reply whose pages the times come from. The recording may have been trimmed since they were written; without it, times count from the first footage there is now.
        #[arg(long, value_name = "SECONDS")]
        offset: Option<f64>,
    },
    /// A contact sheet (JPEG) of frames around a time of a recording, to see what the game did.
    Frames {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// The time to look at, from the recording's start: seconds, m:ss or h:mm:ss.
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        at: f64,
        /// Time the sheet covers, centred on `--at`: seconds, m:ss or h:mm:ss (1 to 600 s, default 30 s).
        #[arg(long, allow_negative_numbers = true, value_parser = steamreplay_core::context::parse_time)]
        span: Option<f64>,
        /// Frames on the sheet, three per row (1 to 12, default 6).
        #[arg(long)]
        tiles: Option<u32>,
        /// The `offsetS` of the `context` reply whose pages the times come from. The recording may have been trimmed since they were written; without it, times count from the first footage there is now.
        #[arg(long, value_name = "SECONDS")]
        offset: Option<f64>,
    },
    /// A recording's highlights.
    Highlights {
        #[command(subcommand)]
        command: HighlightsCommand,
    },
}

#[derive(Subcommand)]
enum HighlightsCommand {
    /// Every record, run and running gag of a recording, records in time order.
    List {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// Keep only records created at or after this time (RFC 3339 with an offset, like `date -Iseconds`).
        #[arg(long)]
        since: Option<String>,
        /// Print plain text instead of JSON: one `mm:ss–mm:ss | kind | rank | title` line per record, in time order (`h:mm:ss` from an hour on), then one `gag | title | member ranges` line per running gag. Nothing recorded, no output.
        #[arg(long)]
        lines: bool,
    },
    /// Adds suggestions to a recording's highlights, from stdin: a JSON list, or with `--done` also `{"suggestions": [...], "gags": [{title, reason, members}]}` (running gags of at least 2 record ids). Never changes or removes existing records.
    Suggest {
        /// The recording id, as `recordings` prints it.
        #[arg(long)]
        recording: String,
        /// The model that found the suggestions.
        #[arg(long)]
        model: String,
        /// Closes the gather run after this batch (an empty batch is allowed with it) and creates the running gags, which only this call accepts.
        #[arg(long)]
        done: bool,
        /// The `offsetS` of the `context` reply whose pages the times come from. The recording may have been trimmed since they were written; without it, times count from the first footage there is now.
        #[arg(long, value_name = "SECONDS")]
        offset: Option<f64>,
    },
}

/// Runs one CLI call. `args` include the program name. `stdin` is only read by commands that take input.
pub fn run(args: impl IntoIterator<Item = OsString>, stdin: &mut dyn Read, env: &Env) -> Output {
    let cli = match Cli::try_parse_from(args) {
        Ok(cli) => cli,
        Err(e) => return parse_failure(e),
    };
    if cli.verbose {
        logger::enable();
    }
    // Commands that take input read `stdin` themselves, so the others never block on it.
    let result = match cli.command {
        Command::Info => commands::info(env).map(|r| json(&r)),
        Command::Recordings(args) => commands::recordings(env, &args).map(|r| json(&r)),
        Command::Analyze { recording, threads, refetch_speakers } => {
            commands::analyze(env, &recording, threads, refetch_speakers).map(|r| json(&r))
        }
        Command::Transcript { recording, from, to, threads } => {
            commands::transcript(env, &recording, from, to, threads).map(|r| json(&r))
        }
        Command::Context { recording, page, threads } => {
            commands::context(env, &recording, page, threads).map(|r| json(&r))
        }
        Command::Scores { recording, from, to, threads, offset } => {
            commands::scores(env, &recording, from, to, threads, offset).map(|r| json(&r))
        }
        Command::Frames { recording, at, span, tiles, offset } => {
            commands::frames(env, &recording, at, span, tiles, offset).map(|r| json(&r))
        }
        Command::Highlights { command: HighlightsCommand::List { recording, since, lines } } => {
            commands::highlights_list(env, &recording, since.as_deref())
                .map(|r| if lines { r.lines() } else { json(&r) })
        }
        Command::Highlights { command: HighlightsCommand::Suggest { recording, model, done, offset } } => {
            commands::highlights_suggest(env, &recording, &model, done, offset, stdin).map(|r| json(&r))
        }
    };
    match result {
        Ok(stdout) => Output { exit_code: 0, stdout, stderr: String::new() },
        Err(e) => error_output(&e),
    }
}

/// `time` cut to whole milliseconds, the precision of the timestamps the CLI writes: two calls
/// within the same second still order correctly.
fn millis(time: DateTime<FixedOffset>) -> DateTime<FixedOffset> {
    let nanos = time.nanosecond() / 1_000_000 * 1_000_000;
    time.with_nanosecond(nanos).unwrap_or(time)
}

/// A failed call: `{kind, message, details?}` on stderr, exit code 2 for usage errors and 1 for the rest.
pub fn error_output(e: &CliError) -> Output {
    let exit_code = if matches!(e, CliError::Usage(_)) { 2 } else { 1 };
    Output { exit_code, stdout: String::new(), stderr: json(e) }
}

/// `--help` and `--version` print text and succeed; every other parse error is a `usage` error.
fn parse_failure(e: clap::Error) -> Output {
    use clap::error::ErrorKind;
    let text = e.render().to_string();
    match e.kind() {
        ErrorKind::DisplayHelp | ErrorKind::DisplayVersion => {
            Output { exit_code: 0, stdout: text, stderr: String::new() }
        }
        // A command without its subcommand: clap would print the help text.
        ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand => usage_error("missing command (see --help)".into()),
        _ => {
            // First line without the "error: " prefix; the rest is usage and a help hint.
            let first = text.lines().next().unwrap_or_default();
            usage_error(first.strip_prefix("error: ").unwrap_or(first).to_owned())
        }
    }
}

fn usage_error(message: String) -> Output {
    error_output(&CliError::Usage(message))
}

/// A command's failure: a core error (exit code 1) or a mistake in how it was called (exit code 2).
#[derive(Debug)]
pub enum CliError {
    App(AppError),
    /// Wrong arguments, beyond what the parser checks. Kind `usage`.
    Usage(String),
    /// Input (stdin) that is not acceptable, e.g. a suggestion out of range. Kind `invalid`.
    Invalid(String),
}

impl From<AppError> for CliError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}

impl Serialize for CliError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Message<'a> {
            kind: &'static str,
            message: &'a str,
        }
        match self {
            Self::App(e) => e.serialize(serializer),
            Self::Usage(message) => Message { kind: "usage", message }.serialize(serializer),
            Self::Invalid(message) => Message { kind: "invalid", message }.serialize(serializer),
        }
    }
}

pub type CliResult<T> = Result<T, CliError>;

/// One line of JSON with a trailing newline.
fn json(value: &impl Serialize) -> String {
    let mut s = serde_json::to_string(value).unwrap_or_else(|e| {
        serde_json::to_string(&AppError::Parse(format!("could not write the result: {e}").into())).expect("error JSON")
    });
    s.push('\n');
    s
}

mod logger {
    use std::io::Write;

    /// Writes log records to stderr. Only installed with `--verbose`; otherwise logging stays off.
    struct Stderr;

    impl log::Log for Stderr {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }

        fn log(&self, record: &log::Record) {
            let _ = writeln!(std::io::stderr(), "[{} {}] {}", record.level(), record.target(), record.args());
        }

        fn flush(&self) {}
    }

    pub fn enable() {
        if log::set_logger(&Stderr).is_ok() {
            log::set_max_level(log::LevelFilter::Debug);
        }
    }
}
