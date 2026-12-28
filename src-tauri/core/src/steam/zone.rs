//! Steam and Nightcap write the times in their folder and timeline names as UTC; people read them
//! on this PC's clock. Code that shows a time takes the [`Zone`], so that tests can pick one.

use chrono::{Local, NaiveDateTime, TimeZone};

/// The wall-clock time at a UTC time.
pub type Zone = fn(NaiveDateTime) -> NaiveDateTime;

/// This PC's time zone.
pub fn this_pc(utc: NaiveDateTime) -> NaiveDateTime {
    Local.from_utc_datetime(&utc).naive_local()
}
