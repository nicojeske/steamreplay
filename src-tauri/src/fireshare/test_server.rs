//! A scripted HTTP server for the Fireshare tests.

use std::sync::{Arc, Mutex};

use steamreplay_core::error::AppError;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::Client;

/// A server that answers each request with the next scripted response and records the
/// requests (request line plus body, as text). Status 0 closes the connection without an
/// answer; [`HOLD`] keeps it open and never answers. With `auth`, every request must carry that
/// `Authorization` value.
pub async fn serve(script: Vec<(u16, &'static str)>, auth: Option<&'static str>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        let mut held = Vec::new();
        for (status, body) in script {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (head, body_sent) = read_request(&mut sock).await;
            if let Some(auth) = auth {
                assert!(
                    head.lines().any(|l| l.eq_ignore_ascii_case(&format!("authorization: {auth}"))),
                    "no `{auth}` in {head}"
                );
            }
            let line = head.lines().next().unwrap_or_default().to_owned();
            log.lock().unwrap().push(format!("{line}\n{body_sent}"));
            if status == 0 {
                drop(sock);
                continue;
            }
            if status == HOLD {
                held.push(sock);
                continue;
            }
            let reply = format!(
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(reply.as_bytes()).await.unwrap();
            sock.shutdown().await.unwrap();
        }
        if !held.is_empty() {
            std::future::pending::<()>().await;
        }
    });
    (base, seen)
}

/// One request: its head and its body, as text.
async fn read_request(sock: &mut TcpStream) -> (String, String) {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 64 * 1024];
    let header_end = loop {
        let n = sock.read(&mut tmp).await.unwrap();
        assert!(n > 0, "client closed early");
        buf.extend_from_slice(&tmp[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let len: usize = head
        .lines()
        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
        .unwrap_or(0);
    while buf.len() < header_end + len {
        let n = sock.read(&mut tmp).await.unwrap();
        assert!(n > 0, "client closed early");
        buf.extend_from_slice(&tmp[..n]);
    }
    (head, String::from_utf8_lossy(&buf[header_end..]).to_string())
}

/// A server that answers each request with the next of `script`, sent as it is: status line, headers and as
/// much of the body as should arrive. Then it closes the connection, or `Hold`s it open without another
/// byte. Records each request's head in lower case.
pub async fn serve_raw(script: Vec<(String, After)>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        let mut held = Vec::new();
        for (reply, after) in script {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (head, _) = read_request(&mut sock).await;
            log.lock().unwrap().push(head.to_ascii_lowercase());
            sock.write_all(reply.as_bytes()).await.unwrap();
            match after {
                After::Close => sock.shutdown().await.unwrap(),
                After::Hold => held.push(sock),
            }
        }
        if !held.is_empty() {
            std::future::pending::<()>().await;
        }
    });
    (base, seen)
}

/// What [`serve_raw`] does with the connection once the reply is out.
pub enum After {
    Close,
    Hold,
}

/// The status that holds the request open without an answer, until the client gives up.
pub const HOLD: u16 = 1;

/// The scripted server, insisting on the test token.
pub async fn mock(script: Vec<(u16, &'static str)>) -> (String, Arc<Mutex<Vec<String>>>) {
    serve(script, Some("Bearer fsk_test")).await
}

/// The value of form field `name` in a recorded request; `None` when it wasn't sent.
pub fn field(req: &str, name: &str) -> Option<String> {
    let at = req.find(&format!("name=\"{name}\""))?;
    let start = at + req[at..].find("\r\n\r\n")? + 4;
    Some(req[start..].split("\r\n").next()?.to_owned())
}

/// The value of form field `name` in the chunks among `requests`: the same in each.
pub fn chunks_field(requests: &[String], name: &str) -> Option<String> {
    let chunks = requests.iter().filter(|r| r.starts_with("POST /api/upload/token/chunked "));
    let mut values: Vec<_> = chunks.map(|r| field(r, name)).collect();
    values.dedup();
    assert_eq!(values.len(), 1, "{name} differs between the chunks, or there are none: {values:?}");
    values.remove(0)
}

/// A client for the scripted server.
pub fn test_client(base: &str) -> Client {
    Client::for_test(base)
}

/// A client for the scripted server that sends `file` in two chunks.
pub fn in_two_chunks(base: &str, file: &std::path::Path) -> Client {
    let size = std::fs::metadata(file).unwrap().len();
    Client::for_test(base).with_chunks_of(size.div_ceil(2))
}

/// The message of an error from Fireshare, whichever of its kinds.
pub fn message(e: AppError) -> String {
    match e {
        AppError::Fireshare(m) | AppError::Unreachable(m) | AppError::ServerError(m) | AppError::TokenRejected(m) => {
            m.text
        }
        other => panic!("not a Fireshare error: {other:?}"),
    }
}
