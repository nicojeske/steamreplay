//! A small scripted fake of Fireshare's Speaker lookup (`POST /api/voices/identify`, see #105),
//! for the `speakers` step's tests. It answers each request with the next scripted [`Reply`] and
//! records what it was sent: the token, the excerpts and the WAV's format.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

/// The token the tests' settings carry.
pub const TOKEN: &str = "fsk_test_token";

/// The Person [`Reply::Answer`] names.
pub fn nico() -> Value {
    json!({"personId": 7, "tagId": 70, "name": "Nico", "score": 0.61})
}

/// How the fake answers one request.
#[derive(Clone, Copy, Debug)]
pub enum Reply {
    /// 200: every excerpt is Nico ([`nico`]).
    Answer,
    /// 200: no excerpt has a match.
    Nobody,
    /// This status with a short JSON error body.
    Status(u16),
    /// Never answers and keeps the connection open.
    Hold,
}

/// What one request carried.
#[derive(Debug, Clone)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub authorization: Option<String>,
    /// `(id, startS, endS)` of each excerpt, in request order.
    pub excerpts: Vec<(String, f64, f64)>,
    pub wav: Wav,
}

impl Request {
    /// Speech the request carries: its excerpts' lengths added up.
    pub fn speech_s(&self) -> f64 {
        self.excerpts.iter().map(|(_, s, e)| e - s).sum()
    }
}

/// The format of the uploaded WAV.
#[derive(Debug, Clone, PartialEq)]
pub struct Wav {
    pub rate: u32,
    pub channels: u16,
    pub bits: u16,
    pub seconds: f64,
    /// Root mean square of the samples, 0 to 1 (mono 16-bit only, else 0).
    pub rms: f64,
    /// The samples, -1 to 1 (mono 16-bit only, else none).
    pub samples: Vec<f32>,
}

pub struct FakeFireshare {
    pub url: String,
    seen: Arc<Mutex<Vec<Request>>>,
}

impl FakeFireshare {
    /// Starts the fake on a free local port. After the script, every request gets a 500.
    pub fn start(script: Vec<Reply>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            let mut script = script.into_iter();
            let mut held = Vec::new();
            for sock in listener.incoming() {
                let Ok(mut sock) = sock else { continue };
                let Some(request) = read_request(&mut sock) else { continue };
                let excerpts = request.excerpts.clone();
                log.lock().unwrap().push(request);
                let (status, body) = match script.next().unwrap_or(Reply::Status(500)) {
                    Reply::Answer => (200, answer(&excerpts, nico())),
                    Reply::Nobody => (200, answer(&excerpts, Value::Null)),
                    Reply::Status(s) => (s, json!({"error": "scripted"}).to_string()),
                    Reply::Hold => {
                        held.push(sock);
                        continue;
                    }
                };
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(reply.as_bytes());
            }
        });
        Self { url, seen }
    }

    /// The requests so far.
    pub fn requests(&self) -> Vec<Request> {
        self.seen.lock().unwrap().clone()
    }
}

/// A URL nothing listens on.
pub fn refusing_url() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", listener.local_addr().unwrap())
}

fn answer(excerpts: &[(String, f64, f64)], matched: Value) -> String {
    let list: Vec<Value> = excerpts.iter().map(|(id, _, _)| json!({"id": id, "match": matched})).collect();
    json!({ "excerpts": list }).to_string()
}

fn read_request(sock: &mut TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(sock.try_clone().ok()?);
    let mut first = String::new();
    reader.read_line(&mut first).ok()?;
    let mut parts = first.split_whitespace();
    let (method, path) = (parts.next()?.to_owned(), parts.next()?.to_owned());
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        let (k, v) = line.split_once(':')?;
        headers.push((k.trim().to_ascii_lowercase(), v.trim().to_owned()));
    }
    let header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    let body = if header("transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case("chunked")) {
        let mut body = Vec::new();
        loop {
            let mut size = String::new();
            reader.read_line(&mut size).ok()?;
            let n = usize::from_str_radix(size.trim(), 16).ok()?;
            let mut chunk = vec![0; n + 2];
            reader.read_exact(&mut chunk).ok()?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        body
    } else {
        let len: usize = header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        let mut body = vec![0; len];
        reader.read_exact(&mut body).ok()?;
        body
    };
    let boundary = header("content-type")?.split("boundary=").nth(1)?.trim_matches('"').to_owned();
    let (mut excerpts, mut wav) = (Vec::new(), None);
    for (name, content) in multipart(&body, &boundary) {
        match name.as_str() {
            "excerpts" => {
                let list: Vec<Value> = serde_json::from_slice(content).expect("excerpts are a JSON list");
                excerpts = list
                    .iter()
                    .map(|e| {
                        let id = e["id"].as_str().expect("a string id").to_owned();
                        (id, e["startS"].as_f64().unwrap(), e["endS"].as_f64().unwrap())
                    })
                    .collect();
            }
            "audio" => wav = Some(read_wav(content)),
            _ => {}
        }
    }
    Some(Request { method, path, authorization: header("authorization"), excerpts, wav: wav.expect("an audio part") })
}

/// `(name, content)` of each part of a multipart body.
fn multipart<'a>(body: &'a [u8], boundary: &str) -> Vec<(String, &'a [u8])> {
    let delimiter = format!("--{boundary}");
    let d = delimiter.as_bytes();
    let starts: Vec<usize> = body.windows(d.len()).enumerate().filter(|(_, w)| *w == d).map(|(i, _)| i).collect();
    starts
        .windows(2)
        .filter_map(|pair| {
            let part = &body[pair[0] + d.len()..pair[1]];
            let split = part.windows(4).position(|w| w == b"\r\n\r\n")?;
            let head = String::from_utf8_lossy(&part[..split]);
            let name = head.split("name=\"").nth(1)?.split('"').next()?.to_owned();
            let content = &part[split + 4..part.len() - 2];
            Some((name, content))
        })
        .collect()
}

fn read_wav(data: &[u8]) -> Wav {
    assert_eq!(&data[..4], b"RIFF", "a RIFF file");
    assert_eq!(&data[8..12], b"WAVE");
    let u16_at = |i: usize| u16::from_le_bytes([data[i], data[i + 1]]);
    let u32_at = |i: usize| u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
    assert_eq!(&data[12..16], b"fmt ");
    assert_eq!(u16_at(20), 1, "PCM");
    let (channels, rate, bits) = (u16_at(22), u32_at(24), u16_at(34));
    assert_eq!(&data[36..40], b"data");
    let len = u32_at(40) as usize;
    assert_eq!(data.len(), 44 + len, "the data chunk fills the file");
    let frame = usize::from(channels) * usize::from(bits / 8);
    let samples: Vec<f32> = if (channels, bits) == (1, 16) {
        data[44..].as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0).collect()
    } else {
        Vec::new()
    };
    let sum: f64 = samples.iter().map(|s| f64::from(*s).powi(2)).sum();
    let rms = (sum / samples.len().max(1) as f64).sqrt();
    Wav { rate, channels, bits, seconds: (len / frame) as f64 / f64::from(rate), rms, samples }
}
