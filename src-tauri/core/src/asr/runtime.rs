//! onnxruntime sessions for the ASR models: one process-wide environment whose log goes to the
//! `log` crate (onnxruntime would otherwise print to stderr), and model errors as `model`.

use std::path::Path;
use std::sync::{Arc, OnceLock};

use ort::environment::Environment;
use ort::logging::LogLevel;
use ort::session::Session;

use crate::error::{AppError, AppResult};

/// An onnxruntime problem as a `model` error.
pub(crate) fn model_err(what: &str) -> impl Fn(ort::Error) -> AppError + '_ {
    move |e| AppError::Model(format!("{what}: {e}"))
}

/// onnxruntime allows one environment per process; it lives as long as the process.
fn environment() -> AppResult<&'static Environment> {
    static ENV: OnceLock<Result<Environment, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        ort::init()
            .with_name("steamreplay")
            .with_logger(Arc::new(|level, category, _id, _location, message| match level {
                LogLevel::Fatal | LogLevel::Error | LogLevel::Warning => {
                    log::warn!(target: "onnxruntime", "{category}: {message}")
                }
                LogLevel::Info | LogLevel::Verbose => {}
            }))
            .build()
            .map_err(|e| e.to_string())
    })
    .as_ref()
    .map_err(|e| AppError::Model(format!("onnxruntime: {e}")))
}

/// A CPU session for the model at `path` with `threads` threads inside an operator.
pub(crate) fn session(path: &Path, threads: usize) -> AppResult<Session> {
    let what = path.file_name().map_or_else(|| path.display().to_string(), |n| n.to_string_lossy().into_owned());
    let err = |e: ort::Error| AppError::Model(format!("{what}: {e}"));
    Session::builder(environment()?)
        .map_err(err)?
        .with_log_level(LogLevel::Warning)
        .map_err(|e| err(e.into()))?
        .with_intra_threads(threads)
        .map_err(|e| err(e.into()))?
        .commit_from_file(path)
        .map_err(err)
}
