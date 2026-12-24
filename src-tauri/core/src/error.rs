use serde::Serialize;
use specta::Type;

/// The error and its causes, e.g. "error sending request: connection refused".
pub fn error_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut source = e.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}

/// The single error type returned by every command.
/// Serialises to `{ kind, message }` for the frontend.
#[derive(Debug, Clone, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Io(String),
    #[error("{0}")]
    Parse(String),
    #[error("{0}")]
    Store(String),
    #[error("{0}")]
    Ffmpeg(String),
    /// This export can't be made as asked, e.g. it is too long for its size limit. The message is
    /// written for the person.
    #[error("{0}")]
    Refused(String),
    #[error("{0}")]
    Fireshare(String),
    /// The laughter model is missing or failed (M15).
    #[error("{0}")]
    Model(String),
    /// What is stored doesn't allow the change, e.g. a highlight decision on a record whose status
    /// changed since it was read.
    #[error("{0}")]
    Conflict(String),
    /// Fireshare refused a Correction save: the Correction it extends was reverted or replaced since.
    #[error("{0}")]
    CorrectionReset(String),
    /// Fireshare could not be reached or failed itself (5xx): the same request may work later, unlike
    /// a refusal ([`AppError::Fireshare`]).
    #[error("{0}")]
    Unavailable(String),
    /// Fireshare rejected the API token (401): nothing works until the app is connected again.
    #[error("{0}")]
    TokenRejected(String),
    #[error("cancelled")]
    Cancelled,
}

// Exported to the frontend: a new variant changes the app's `src/bindings.ts`.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AppErrorKind {
    NotFound,
    Io,
    Parse,
    Store,
    Ffmpeg,
    Refused,
    Fireshare,
    Model,
    Conflict,
    CorrectionReset,
    Unavailable,
    TokenRejected,
    Cancelled,
}

#[derive(Serialize, Type)]
#[serde(rename = "AppError")]
pub struct AppErrorPayload {
    pub kind: AppErrorKind,
    pub message: String,
}

impl AppError {
    pub fn io(context: impl std::fmt::Display, err: std::io::Error) -> Self {
        Self::Io(format!("{context}: {err}"))
    }

    /// The error with `prefix: ` in front of its message, keeping its kind. `Cancelled` stays as it is.
    pub fn prefixed(self, prefix: &str) -> Self {
        let m = |s: String| format!("{prefix}: {s}");
        match self {
            Self::NotFound(s) => Self::NotFound(m(s)),
            Self::Io(s) => Self::Io(m(s)),
            Self::Parse(s) => Self::Parse(m(s)),
            Self::Store(s) => Self::Store(m(s)),
            Self::Ffmpeg(s) => Self::Ffmpeg(m(s)),
            Self::Refused(s) => Self::Refused(m(s)),
            Self::Fireshare(s) => Self::Fireshare(m(s)),
            Self::Model(s) => Self::Model(m(s)),
            Self::Conflict(s) => Self::Conflict(m(s)),
            Self::CorrectionReset(s) => Self::CorrectionReset(m(s)),
            Self::Unavailable(s) => Self::Unavailable(m(s)),
            Self::TokenRejected(s) => Self::TokenRejected(m(s)),
            Self::Cancelled => Self::Cancelled,
        }
    }

    fn payload(&self) -> AppErrorPayload {
        let kind = match self {
            Self::NotFound(_) => AppErrorKind::NotFound,
            Self::Io(_) => AppErrorKind::Io,
            Self::Parse(_) => AppErrorKind::Parse,
            Self::Store(_) => AppErrorKind::Store,
            Self::Ffmpeg(_) => AppErrorKind::Ffmpeg,
            Self::Refused(_) => AppErrorKind::Refused,
            Self::Fireshare(_) => AppErrorKind::Fireshare,
            Self::Model(_) => AppErrorKind::Model,
            Self::Conflict(_) => AppErrorKind::Conflict,
            Self::CorrectionReset(_) => AppErrorKind::CorrectionReset,
            Self::Unavailable(_) => AppErrorKind::Unavailable,
            Self::TokenRejected(_) => AppErrorKind::TokenRejected,
            Self::Cancelled => AppErrorKind::Cancelled,
        };
        AppErrorPayload { kind, message: self.to_string() }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.payload().serialize(serializer)
    }
}

impl Type for AppError {
    fn definition(types: &mut specta::Types) -> specta::datatype::DataType {
        AppErrorPayload::definition(types)
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prefix_goes_in_front_of_the_message_and_keeps_the_kind() {
        let e = AppError::Model("gone".into()).prefixed("laughter");
        assert!(matches!(&e, AppError::Model(m) if m == "laughter: gone"), "{e:?}");
        assert!(matches!(AppError::Cancelled.prefixed("x"), AppError::Cancelled));
    }
}
