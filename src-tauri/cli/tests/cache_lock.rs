//! Several callers on one recording: one makes the missing caches, the others wait for it and
//! load them. The test thread plays the caller that makes them by holding the recording's cache
//! lock itself, so no test depends on how long a real analysis takes.

mod common;

use std::thread;
use std::time::Duration;

use common::{MAIN_ID, PRUNED_ID, TestEnv, join_within};

/// Long enough for a call that doesn't wait to fail on the fake (non-audio) chunks.
const WAIT: Duration = Duration::from_millis(500);

#[test]
fn callers_wait_for_the_caches_another_process_makes_and_load_them() {
    let t = TestEnv::with_recordings();
    let lock = t.hold_cache_lock(MAIN_ID);
    let analyze = t.spawn(&["analyze", "--recording", MAIN_ID]);
    let context = t.spawn(&["context", "--recording", MAIN_ID]);
    thread::sleep(WAIT);
    assert!(!analyze.is_finished() && !context.is_finished(), "both calls wait for the lock");
    // The holder makes the caches, then frees the lock.
    t.place_caches(MAIN_ID, true, true);
    t.place_sounds(MAIN_ID);
    t.place_transcript(MAIN_ID);
    drop(lock);
    let r = join_within(analyze, 30).ok();
    for step in ["waveform", "sounds", "transcript"] {
        assert_eq!(r["steps"][step]["cached"], true, "{r}");
    }
    let c = join_within(context, 30).ok();
    assert_eq!(c["pages"].as_array().unwrap().len(), 2, "{c}");
}

#[test]
fn a_warmed_up_recording_is_read_without_waiting_for_the_lock() {
    let t = TestEnv::with_recordings();
    t.place_caches(MAIN_ID, true, true);
    t.place_sounds(MAIN_ID);
    t.place_transcript(MAIN_ID);
    let _lock = t.hold_cache_lock(MAIN_ID);
    let r = join_within(t.spawn(&["analyze", "--recording", MAIN_ID]), 30).ok();
    assert_eq!(r["steps"]["transcript"]["cached"], true, "{r}");
}

#[test]
fn another_recordings_lock_is_not_waited_for() {
    let t = TestEnv::with_recordings();
    t.hide_models();
    t.place_caches(MAIN_ID, true, true);
    let _other = t.hold_cache_lock(PRUNED_ID);
    let e = join_within(t.spawn(&["analyze", "--recording", MAIN_ID]), 30).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("sounds: "), "{e}");
}

#[test]
fn a_lock_file_left_behind_by_a_killed_process_does_not_block() {
    let t = TestEnv::with_recordings();
    t.hide_models();
    t.place_caches(MAIN_ID, true, true);
    drop(t.open_cache_lock(MAIN_ID));
    let e = join_within(t.spawn(&["analyze", "--recording", MAIN_ID]), 30).err(1);
    assert!(e["message"].as_str().unwrap().starts_with("sounds: "), "{e}");
}

#[test]
fn a_finished_call_frees_the_lock() {
    let t = TestEnv::with_recordings();
    t.hide_models();
    t.place_caches(MAIN_ID, true, true);
    t.run(&["analyze", "--recording", MAIN_ID]).err(1);
    t.open_cache_lock(MAIN_ID).try_lock().expect("the lock is free after the call");
}
