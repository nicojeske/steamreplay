use serde::Serialize;
use serde::ser::SerializeStruct;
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

/// The sentence for a file that isn't where it was.
pub const FILE_GONE: &str = "The file is gone, or its drive is not connected";

/// What an error says: a sentence for the person, and what helps to find its cause, such as an HTTP
/// status with its body, a request's address, an error chain or ffmpeg's output. The app shows only the
/// sentence; Copy adds the details, and so do the log ([`AppError::full`]) and the CLI's output.
/// Serialising an [`AppError`] with details logs both.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    pub text: String,
    pub details: Option<String>,
}

impl Message {
    /// Blank `details` are none.
    pub fn new(text: impl Into<String>, details: impl Into<String>) -> Self {
        let details = details.into();
        Self { text: text.into(), details: (!details.trim().is_empty()).then_some(details) }
    }

    fn prefixed(self, prefix: &str) -> Self {
        Self { text: format!("{prefix}: {}", self.text), ..self }
    }
}

impl From<String> for Message {
    fn from(text: String) -> Self {
        Self { text, details: None }
    }
}

impl From<&str> for Message {
    fn from(text: &str) -> Self {
        text.to_owned().into()
    }
}

impl std::fmt::Display for Message {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text)
    }
}

/// Who has the current Correction of a clip whose save or revert Fireshare refused as outdated.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChangedBy {
    /// Who saved it last (display name).
    pub name: Option<String>,
    /// The connected account itself saved it last.
    pub by_you: bool,
    pub at: Option<String>,
}

/// The single error type returned by every command. Prints as its sentence.
/// Serialises to `{ kind, message, details? }` for the frontend.
#[derive(Debug, Clone, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Io(Message),
    #[error("{0}")]
    Parse(Message),
    #[error("{0}")]
    Store(String),
    #[error("{0}")]
    Ffmpeg(Message),
    /// This export can't be made as asked, e.g. it is too long for its size limit. The message is
    /// written for the person.
    #[error("{0}")]
    Refused(String),
    #[error("{0}")]
    Fireshare(Message),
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
    /// Fireshare refused a Correction save or a revert: the clip was changed since it was loaded.
    #[error("The clip was changed since you loaded it.")]
    CorrectionOutdated(ChangedBy),
    /// Fireshare refused to start a Correction: the clip was transcribed again since it was loaded.
    #[error("{0}")]
    TranscriptOutdated(String),
    /// No answer came from Fireshare: the same request may work later.
    #[error("{0}")]
    Unreachable(Message),
    /// Fireshare failed itself (5xx): the same request may work later, unlike a refusal
    /// ([`AppError::Fireshare`]).
    #[error("{0}")]
    ServerError(Message),
    /// Fireshare rejected the API token (401): nothing works until the app is connected again.
    #[error("{0}")]
    TokenRejected(Message),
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
    CorrectionOutdated,
    TranscriptOutdated,
    Unreachable,
    ServerError,
    TokenRejected,
    Cancelled,
}

/// What an error serialises to. A module of its own, as the bindings take the type's name.
mod payload {
    /// `details` is left out when there are none. `Serialize` is only for the field's `rename`: the error
    /// writes itself.
    #[derive(specta::Type, serde::Serialize)]
    pub struct AppError {
        pub kind: super::AppErrorKind,
        /// The sentence for the person.
        pub message: String,
        /// Technical details, for Copy.
        #[specta(optional)]
        pub details: Option<String>,
        /// Who changed the clip, with the `correctionOutdated` kind.
        #[specta(optional)]
        #[serde(rename = "changedBy")]
        pub changed_by: Option<super::ChangedBy>,
    }
}

impl AppError {
    /// A file or folder that failed: the sentence is what is wrong in plain words, `context` (its path)
    /// and the system's text are the details.
    pub fn io(context: impl std::fmt::Display, err: std::io::Error) -> Self {
        use std::io::ErrorKind;
        let sentence = match err.kind() {
            ErrorKind::StorageFull => "The drive is full",
            ErrorKind::PermissionDenied => "SteamReplay may not read or write a file it needs",
            ErrorKind::NotFound => FILE_GONE,
            _ => "A file could not be read or written",
        };
        Self::Io(Message::new(sentence, format!("{context}: {err}")))
    }

    /// The error with `prefix: ` in front of its message, keeping its kind. `Cancelled` stays as it is.
    pub fn prefixed(self, prefix: &str) -> Self {
        let m = |s: String| format!("{prefix}: {s}");
        match self {
            Self::NotFound(s) => Self::NotFound(m(s)),
            Self::Io(s) => Self::Io(s.prefixed(prefix)),
            Self::Parse(s) => Self::Parse(s.prefixed(prefix)),
            Self::Store(s) => Self::Store(m(s)),
            Self::Ffmpeg(s) => Self::Ffmpeg(s.prefixed(prefix)),
            Self::Refused(s) => Self::Refused(m(s)),
            Self::Fireshare(s) => Self::Fireshare(s.prefixed(prefix)),
            Self::Model(s) => Self::Model(m(s)),
            Self::Conflict(s) => Self::Conflict(m(s)),
            Self::CorrectionReset(s) => Self::CorrectionReset(m(s)),
            Self::CorrectionOutdated(c) => Self::CorrectionOutdated(c),
            Self::TranscriptOutdated(s) => Self::TranscriptOutdated(m(s)),
            Self::Unreachable(s) => Self::Unreachable(s.prefixed(prefix)),
            Self::ServerError(s) => Self::ServerError(s.prefixed(prefix)),
            Self::TokenRejected(s) => Self::TokenRejected(s.prefixed(prefix)),
            Self::Cancelled => Self::Cancelled,
        }
    }

    /// The technical details, if the sentence leaves any out.
    pub fn details(&self) -> Option<&str> {
        match self {
            Self::Io(m)
            | Self::Parse(m)
            | Self::Ffmpeg(m)
            | Self::Fireshare(m)
            | Self::Unreachable(m)
            | Self::ServerError(m)
            | Self::TokenRejected(m) => m.details.as_deref(),
            Self::NotFound(_)
            | Self::Store(_)
            | Self::Refused(_)
            | Self::Model(_)
            | Self::Conflict(_)
            | Self::CorrectionReset(_)
            | Self::CorrectionOutdated(_)
            | Self::TranscriptOutdated(_)
            | Self::Cancelled => None,
        }
    }

    /// The sentence with the technical details, for the log.
    pub fn full(&self) -> String {
        match self.details() {
            Some(details) => format!("{self} ({details})"),
            None => self.to_string(),
        }
    }

    fn payload(&self) -> payload::AppError {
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
            Self::CorrectionOutdated(_) => AppErrorKind::CorrectionOutdated,
            Self::TranscriptOutdated(_) => AppErrorKind::TranscriptOutdated,
            Self::Unreachable(_) => AppErrorKind::Unreachable,
            Self::ServerError(_) => AppErrorKind::ServerError,
            Self::TokenRejected(_) => AppErrorKind::TokenRejected,
            Self::Cancelled => AppErrorKind::Cancelled,
        };
        let changed_by = match self {
            Self::CorrectionOutdated(changed_by) => Some(changed_by.clone()),
            _ => None,
        };
        payload::AppError { kind, message: self.to_string(), details: self.details().map(str::to_owned), changed_by }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // Every error an app command answers with and every one the CLI prints passes here, so here
        // the log gets what the sentence leaves out.
        if self.details().is_some() {
            log::warn!("{}", self.full());
        }
        let payload::AppError { kind, message, details, changed_by } = self.payload();
        let fields = 2 + usize::from(details.is_some()) + usize::from(changed_by.is_some());
        let mut out = serializer.serialize_struct("AppError", fields)?;
        out.serialize_field("kind", &kind)?;
        out.serialize_field("message", &message)?;
        if let Some(details) = details {
            out.serialize_field("details", &details)?;
        }
        if let Some(changed_by) = changed_by {
            out.serialize_field("changedBy", &changed_by)?;
        }
        out.end()
    }
}

impl Type for AppError {
    fn definition(types: &mut specta::Types) -> specta::datatype::DataType {
        payload::AppError::definition(types)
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
        let e = AppError::Ffmpeg(Message::new("ffmpeg failed", "exit status: 1")).prefixed("laughter");
        assert_eq!((e.to_string().as_str(), e.details()), ("laughter: ffmpeg failed", Some("exit status: 1")));
    }

    #[test]
    fn a_file_error_says_plainly_what_is_wrong_and_keeps_path_and_cause_as_details() {
        use std::io::{Error, ErrorKind};
        let said = |kind: ErrorKind| AppError::io("/home/ben/v.mp4", Error::new(kind, "os error 13"));
        for (kind, sentence) in [
            (ErrorKind::StorageFull, "The drive is full"),
            (ErrorKind::PermissionDenied, "SteamReplay may not read or write a file it needs"),
            (ErrorKind::NotFound, FILE_GONE),
            (ErrorKind::Other, "A file could not be read or written"),
        ] {
            let e = said(kind);
            assert_eq!((e.to_string().as_str(), e.details()), (sentence, Some("/home/ben/v.mp4: os error 13")));
        }
    }

    #[test]
    fn an_outdated_refusal_hands_on_who_changed_the_clip() {
        let e = AppError::CorrectionOutdated(ChangedBy { name: Some("Tim".into()), by_you: false, at: None });
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({
                "kind": "correctionOutdated",
                "message": "The clip was changed since you loaded it.",
                "changedBy": { "name": "Tim", "byYou": false, "at": null }
            })
        );
    }

    #[test]
    fn an_error_is_its_sentence_and_hands_on_its_details() {
        let e = AppError::ServerError(Message::new("Fireshare had an error (500)", "HTTP 500: boom"));
        assert_eq!(e.to_string(), "Fireshare had an error (500)");
        assert_eq!(e.full(), "Fireshare had an error (500) (HTTP 500: boom)");
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({
                "kind": "serverError", "message": "Fireshare had an error (500)", "details": "HTTP 500: boom"
            })
        );
        let plain = AppError::Fireshare("No.".into());
        assert_eq!(serde_json::to_value(&plain).unwrap(), serde_json::json!({ "kind": "fireshare", "message": "No." }));
        assert_eq!(plain.full(), "No.");
    }
}
