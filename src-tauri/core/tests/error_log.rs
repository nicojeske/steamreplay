//! A test of its own, as the logger is the process's.

use std::sync::Mutex;

use steamreplay_core::error::{AppError, Message};

static LOGGED: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct Keep;

impl log::Log for Keep {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }

    fn log(&self, record: &log::Record) {
        LOGGED.lock().unwrap().push(record.args().to_string());
    }

    fn flush(&self) {}
}

#[test]
fn an_error_with_details_is_logged_with_them_as_it_is_handed_out() {
    log::set_logger(&Keep).unwrap();
    log::set_max_level(log::LevelFilter::Info);
    let hand_out = |e: AppError| serde_json::to_string(&e).unwrap();

    hand_out(AppError::Ffmpeg(Message::new("ffprobe failed (exit status: 1)", "moov atom not found")));
    hand_out(AppError::NotFound("No chunks".into()));
    hand_out(AppError::Cancelled);

    assert_eq!(*LOGGED.lock().unwrap(), ["ffprobe failed (exit status: 1) (moov atom not found)"]);
}
