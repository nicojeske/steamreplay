//! What a non-success answer of Fireshare says to the user. Shared by the app's Fireshare client and
//! the Speaker lookup.

/// What a 413 means, usually a reverse proxy's.
pub const TOO_LARGE: &str = "The file is too large for the server (413)";

/// Whether `body` is a web page, such as a reverse proxy's error page, which is never shown.
pub fn is_web_page(body: &str) -> bool {
    body.trim_start_matches('\u{feff}').trim_start().starts_with('<')
}

/// The status with the start of the body, for whoever looks for the cause.
pub fn status_details(status: u16, body: &str) -> String {
    match body.trim() {
        "" => format!("HTTP {status}"),
        text => format!("HTTP {status}: {}", text.chars().take(2000).collect::<String>()),
    }
}

/// The message for a non-success answer: a 413 in words, else the status with the start of the
/// body. An empty body or a web page leaves only the status.
pub fn status_message(status: u16, body: &str) -> String {
    if status == 413 {
        return TOO_LARGE.into();
    }
    let start: String = body.trim().chars().take(200).collect();
    status_details(status, if is_web_page(body) { "" } else { &start })
}
