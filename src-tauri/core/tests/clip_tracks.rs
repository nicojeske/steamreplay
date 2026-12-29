//! Which files count as a Clip with Tracks: Fireshare's ADR 0003, and nothing else.

mod common;

use std::path::Path;

use steamreplay_core::tracks::has_tracks;
use steamreplay_testkit::clip_file::{CLIP_WITH_TRACKS, Stream, with_streams};
use tokio_util::sync::CancellationToken;

use common::ffmpeg_or_skip;

#[tokio::test]
async fn a_file_has_tracks_only_with_the_five_named_streams_of_the_contract() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let changed = |change: fn(&mut Vec<Stream>)| {
        let mut streams = CLIP_WITH_TRACKS.to_vec();
        change(&mut streams);
        streams
    };
    let cases = [
        ("all five", true, CLIP_WITH_TRACKS.to_vec()),
        ("one stream missing", false, changed(|s| s.truncate(4))),
        ("only the Mix", false, changed(|s| s.truncate(1))),
        ("a wrong name", false, changed(|s| s[2].name = Some("Microphone"))),
        ("a name in lower case", false, changed(|s| s[2].name = Some("mic"))),
        ("a wrong order", false, changed(|s| s.swap(2, 3))),
        ("another codec", false, changed(|s| s[4].codec = "ac3")),
        ("a second default stream", false, changed(|s| s[1].default = true)),
        ("another default stream", false, changed(|s| (s[0].default, s[1].default) = (false, true))),
        ("five unnamed streams", false, changed(|s| s.iter_mut().for_each(|s| s.name = None))),
    ];
    for (what, expected, streams) in cases {
        let file = tmp.path().join(format!("{what}.mp4"));
        with_streams(&paths.ffmpeg, &file, 0.5, &streams);
        assert_eq!(has_tracks(&paths, &file, &CancellationToken::new()).await.unwrap(), expected, "{what}");
    }
}

#[tokio::test]
async fn a_file_that_cannot_be_read_is_an_error() {
    let Some(paths) = ffmpeg_or_skip() else { return };
    let gone = Path::new("nowhere/clip.mp4");
    assert!(has_tracks(&paths, gone, &CancellationToken::new()).await.is_err());
}
