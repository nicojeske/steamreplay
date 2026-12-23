//! What a non-success answer of Fireshare says to the user. Shared by the app's Fireshare client and
//! the Speaker lookup.

/// Whether `body` is a web page, such as a reverse proxy's error page, which is never shown.
pub fn is_web_page(body: &str) -> bool {
    body.trim_start_matches('\u{feff}').trim_start().starts_with('<')
}

/// The message for a non-success answer: a 413 in words, else the status with the start of the
/// body. An empty body or a web page leaves only the status.
pub fn status_message(status: u16, body: &str) -> String {
    if status == 413 {
        return "The file is too large for the server (413)".into();
    }
    let text = body.trim();
    if text.is_empty() || is_web_page(text) {
        return format!("HTTP {status}");
    }
    format!("HTTP {status}: {}", text.chars().take(200).collect::<String>())
}
