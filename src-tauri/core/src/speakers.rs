//! Speaker guesses: who speaks in each line of a Recording transcript, as Fireshare's Voice
//! Profiles guess it (ADR-0006).

use crate::app::Secret;

/// Where the Fireshare server is and the API token to call it with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connection {
    pub url: String,
    pub token: Secret,
}
