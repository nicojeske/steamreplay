//! Wires the real process into [`steamreplay_cli::run`]: arguments, stdin, the system's folders and clock.

use std::io::Write;
use std::process::ExitCode;

use steamreplay_cli::{Env, Output, error_output, run};

fn main() -> ExitCode {
    let out = match Env::from_system() {
        Ok(env) => run(std::env::args_os(), &mut std::io::stdin().lock(), &env),
        Err(e) => error_output(&e.into()),
    };
    write(out)
}

fn write(out: Output) -> ExitCode {
    let _ = std::io::stdout().lock().write_all(out.stdout.as_bytes());
    let _ = std::io::stderr().lock().write_all(out.stderr.as_bytes());
    ExitCode::from(u8::try_from(out.exit_code).unwrap_or(1))
}
