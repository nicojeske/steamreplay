//! The one call SteamReplay makes to Fireshare's Speaker lookup: `POST /api/voices/identify`
//! with the API token as a bearer token, and a multipart form of
//!
//! - `audio`: one 16 kHz mono 16-bit PCM WAV of the batch's excerpts, joined;
//! - `excerpts`: JSON `[{id, startS, endS}]`, each excerpt's range in that WAV.
//!
//! The answer is `{excerpts: [{id, match: {personId, tagId, name, score} | null}]}` in request
//! order. Anything else becomes a [`Skip`]. The app's own Fireshare client (uploads, review) is
//! separate and stays in the app.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::{Connection, Excerpt, GuessedLine, Person, Skip};
use crate::error::{AppError, AppResult};

const ROUTE: &str = "/api/voices/identify";

pub(super) struct Client {
    url: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExcerptOut {
    id: String,
    start_s: f64,
    end_s: f64,
}

#[derive(Deserialize)]
struct Answer {
    excerpts: Vec<ExcerptIn>,
}

#[derive(Deserialize)]
struct ExcerptIn {
    id: String,
    #[serde(rename = "match")]
    matched: Option<Person>,
}

impl Client {
    pub(super) fn new(conn: &Connection, timeout: Duration) -> AppResult<Self> {
        // Same provider as the app's clients; whichever builds a client first installs it.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10).min(timeout))
            .timeout(timeout)
            .user_agent(concat!("SteamReplay/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::Fireshare(format!("could not set up HTTP: {}", chain(&e))))?;
        Ok(Self { url: conn.url.trim().trim_end_matches('/').to_owned(), token: conn.token.0.clone(), http })
    }

    /// Who speaks in each of `excerpts`, whose audio (with padding) is in `windows`: `(first
    /// sample, samples)` at `rate`, one per excerpt.
    pub(super) async fn identify(
        &self,
        excerpts: &[Excerpt],
        windows: &[(i64, Vec<f32>)],
        rate: u32,
    ) -> AppResult<Result<Vec<GuessedLine>, Skip>> {
        let mut out = Vec::with_capacity(excerpts.len());
        let mut offset = 0usize;
        for (e, (from, samples)) in excerpts.iter().zip(windows) {
            let start = offset as f64 + (e.start_s * f64::from(rate)).round() - *from as f64;
            let start_s = round3(start / f64::from(rate));
            out.push(ExcerptOut { id: id_of(e), start_s, end_s: round3(start_s + e.end_s - e.start_s) });
            offset += samples.len();
        }
        let wav = wav(windows.iter().flat_map(|(_, s)| s), offset, rate);
        let json = serde_json::to_string(&out).expect("excerpts serialise");
        let audio = reqwest::multipart::Part::bytes(wav)
            .file_name("excerpts.wav")
            .mime_str("audio/wav")
            .expect("a valid mime type");
        let form = reqwest::multipart::Form::new().text("excerpts", json).part("audio", audio);
        let sent = self.http.post(format!("{}{ROUTE}", self.url)).bearer_auth(&self.token).multipart(form).send().await;
        let resp = match sent {
            Ok(r) => r,
            Err(e) => return Ok(Err(Skip::Unreachable(chain(&e)))),
        };
        let status = resp.status().as_u16();
        let body = match resp.text().await {
            Ok(b) => b,
            Err(e) => return Ok(Err(Skip::Unreachable(chain(&e)))),
        };
        let skip = match status {
            200..=299 => None,
            401 | 403 => Some(Skip::Rejected),
            404 | 405 => Some(Skip::NoRoute),
            503 => Some(Skip::Unavailable),
            _ => {
                Some(Skip::ServerError(format!("HTTP {status}: {}", body.trim().chars().take(200).collect::<String>())))
            }
        };
        if let Some(skip) = skip {
            return Ok(Err(skip));
        }
        let answer: Answer = match serde_json::from_str(&body) {
            Ok(a) => a,
            Err(e) => return Ok(Err(Skip::ServerError(format!("an answer that isn't the lookup's: {e}")))),
        };
        if answer.excerpts.len() != excerpts.len() || answer.excerpts.iter().zip(&out).any(|(a, o)| a.id != o.id) {
            return Ok(Err(Skip::ServerError("the answer doesn't list the excerpts that were sent".into())));
        }
        Ok(Ok(excerpts
            .iter()
            .zip(answer.excerpts)
            .map(|(e, a)| GuessedLine { start_s: e.start_s, end_s: e.end_s, guess: a.matched })
            .collect()))
    }
}

/// An excerpt's id: its start in the recording, in milliseconds.
fn id_of(e: &Excerpt) -> String {
    format!("{}", (e.start_s * 1000.0).round() as i64)
}

fn round3(s: f64) -> f64 {
    (s * 1000.0).round() / 1000.0
}

/// A mono 16-bit PCM WAV of `count` samples.
fn wav<'a>(samples: impl Iterator<Item = &'a f32>, count: usize, rate: u32) -> Vec<u8> {
    let data_len = (count * 2) as u32;
    let mut out = Vec::with_capacity(44 + count * 2);
    out.extend(b"RIFF");
    out.extend((36 + data_len).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // PCM
    out.extend(1u16.to_le_bytes()); // mono
    out.extend(rate.to_le_bytes());
    out.extend((rate * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data_len.to_le_bytes());
    for s in samples {
        out.extend(((s.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    out
}

/// An error with its sources, so "error sending request" says why.
fn chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut source = e.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}
