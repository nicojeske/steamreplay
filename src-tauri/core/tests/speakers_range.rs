//! The people guessed inside ranges of a Recording, read from the caches the CLI left, through
//! `speakers::people_in`.

use std::path::Path;

use steamreplay_core::app::You;
use steamreplay_core::media::listen::Listen;
use steamreplay_core::speakers::{self, GuessedLine, Guesses, Person};
use steamreplay_core::steam::locate::SteamAccount;
use steamreplay_core::steam::recordings::{SessionDetail, get_session};
use steamreplay_core::transcript::{self, Segment, Transcript, Word};

/// A recording of 60 s under `root`.
fn detail(root: &Path) -> SessionDetail {
    let dir = root.join("video/bg_1445790_20261015_210120");
    std::fs::create_dir_all(&dir).unwrap();
    for n in 1..=20 {
        std::fs::write(dir.join(format!("chunk-stream0-{n:05}.m4s")), b"v").unwrap();
    }
    let account = SteamAccount { account_id: "1".into(), recordings_root: root.to_owned(), export_dir: None };
    get_session(&[account], &Default::default(), "1/bg/bg_1445790_20261015_210120", |utc| utc).unwrap()
}

fn person(id: i64, name: &str) -> Person {
    Person { person_id: id, tag_id: id + 100, name: name.to_owned(), score: 0.6 }
}

fn line(start_s: f64, end_s: f64, guess: Option<Person>) -> GuessedLine {
    GuessedLine { start_s, end_s, guess }
}

fn transcript(model_word: &str) -> Transcript {
    let words = vec![Word::new(1.0, 3.0, model_word)];
    Transcript {
        model: steamreplay_core::asr::model_id(),
        duration_s: 60.0,
        speech_s: 2.0,
        segments: vec![Segment { start_s: 1.0, end_s: 3.0, text: model_word.to_owned(), words, ..Default::default() }],
    }
}

/// Places the transcript and, when given, its Speaker guesses under `root`.
fn place(root: &Path, t: &Transcript, guesses: Option<&[GuessedLine]>) {
    let detail = detail(root);
    transcript::save(&transcript::cache_file(root, &detail, Listen::Mix), t).unwrap();
    if let Some(lines) = guesses {
        let path = speakers::cache_for(root, &detail.summary.id, &detail.chunks);
        speakers::save(&path, t, &Guesses { lines: lines.to_vec() }).unwrap();
    }
}

fn names(root: &Path, ranges: &[(f64, f64)]) -> Vec<String> {
    speakers::people_in(root, &detail(root), None, ranges).into_iter().map(|p| p.name).collect()
}

#[test]
fn a_line_inside_the_range_counts() {
    let dir = tempfile::tempdir().unwrap();
    place(dir.path(), &transcript("a"), Some(&[line(10.0, 14.0, Some(person(1, "Nico")))]));
    assert_eq!(names(dir.path(), &[(5.0, 20.0)]), ["Nico"]);
}

#[test]
fn a_line_overlapping_only_the_edge_of_the_range_counts() {
    let dir = tempfile::tempdir().unwrap();
    let lines = [line(0.0, 10.5, Some(person(1, "Nico"))), line(19.5, 30.0, Some(person(2, "Jan")))];
    place(dir.path(), &transcript("a"), Some(&lines));
    assert_eq!(names(dir.path(), &[(10.0, 20.0)]), ["Nico", "Jan"]);
}

#[test]
fn a_line_only_touching_the_range_does_not_count() {
    let dir = tempfile::tempdir().unwrap();
    let lines = [line(0.0, 10.0, Some(person(1, "Nico"))), line(20.0, 30.0, Some(person(2, "Jan")))];
    place(dir.path(), &transcript("a"), Some(&lines));
    assert!(names(dir.path(), &[(10.0, 20.0)]).is_empty());
}

#[test]
fn several_ranges_collect_people_from_each_without_repeats() {
    let dir = tempfile::tempdir().unwrap();
    let lines = [
        line(10.0, 12.0, Some(person(1, "Nico"))),
        line(50.0, 53.0, Some(person(2, "Jan"))),
        line(60.0, 62.0, Some(person(1, "Nico"))),
        line(80.0, 83.0, Some(person(3, "Lena"))),
    ];
    place(dir.path(), &transcript("a"), Some(&lines));
    // Lena's line is in neither Segment.
    assert_eq!(names(dir.path(), &[(9.0, 13.0), (49.0, 70.0)]), ["Nico", "Jan"]);
}

#[test]
fn lines_without_a_guess_name_nobody() {
    let dir = tempfile::tempdir().unwrap();
    place(dir.path(), &transcript("a"), Some(&[line(10.0, 14.0, None), line(15.0, 18.0, Some(person(1, "Nico")))]));
    assert_eq!(names(dir.path(), &[(9.0, 14.5)]), Vec::<String>::new());
    assert_eq!(names(dir.path(), &[(9.0, 20.0)]), ["Nico"]);
}

#[test]
fn people_keep_their_tag_so_the_picker_can_match_it() {
    let dir = tempfile::tempdir().unwrap();
    place(dir.path(), &transcript("a"), Some(&[line(10.0, 14.0, Some(person(7, "Nico")))]));
    let found = speakers::people_in(dir.path(), &detail(dir.path()), None, &[(0.0, 60.0)]);
    assert_eq!(found.iter().map(|p| p.tag_id).collect::<Vec<_>>(), [Some(107)]);
}

#[test]
fn no_guesses_cache_means_no_people() {
    let dir = tempfile::tempdir().unwrap();
    place(dir.path(), &transcript("a"), None);
    assert!(names(dir.path(), &[(0.0, 60.0)]).is_empty());
}

#[test]
fn no_transcript_means_no_people() {
    let dir = tempfile::tempdir().unwrap();
    assert!(names(dir.path(), &[(0.0, 60.0)]).is_empty());
}

#[test]
fn guesses_made_from_another_transcript_are_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let old = transcript("a");
    let detail = detail(dir.path());
    let path = speakers::cache_for(dir.path(), &detail.summary.id, &detail.chunks);
    speakers::save(&path, &old, &Guesses { lines: vec![line(10.0, 14.0, Some(person(1, "Nico")))] }).unwrap();
    // The transcript was made again with other words.
    transcript::save(&transcript::cache_file(dir.path(), &detail, Listen::Mix), &transcript("b")).unwrap();
    assert!(names(dir.path(), &[(0.0, 60.0)]).is_empty());
}

/// The transcript of one Track: a line of three words, a second apart, at each of `starts`.
fn track_transcript(starts: &[f64]) -> Transcript {
    let words: Vec<Word> = starts
        .iter()
        .flat_map(|&s| (0..3).map(move |i| Word::new(s + f64::from(i), s + f64::from(i) + 0.5, "w")))
        .collect();
    let segment = Segment { start_s: starts[0], end_s: 60.0, text: "w".into(), words, ..Default::default() };
    Transcript { segments: vec![segment], ..transcript("a") }
}

#[test]
fn the_mic_track_adds_the_you_are_person_where_they_speak() {
    let dir = tempfile::tempdir().unwrap();
    let detail = SessionDetail { separate_tracks: true, ..detail(dir.path()) };
    let (mic, voice) = (track_transcript(&[5.0, 40.0]), track_transcript(&[10.0, 20.0]));
    for (listen, t) in [(Listen::Mic, &mic), (Listen::Voice, &voice)] {
        transcript::save(&transcript::cache_file(dir.path(), &detail, listen), t).unwrap();
    }
    let nico = You { person_id: 1, name: "Nico".into(), server: "https://clips.example.com".into() };
    let heard = |ranges: &[(f64, f64)], you: Option<&You>| -> Vec<(Option<i64>, String)> {
        speakers::people_in(dir.path(), &detail, you, ranges).into_iter().map(|p| (p.tag_id, p.name)).collect()
    };
    assert_eq!(heard(&[(0.0, 60.0)], Some(&nico)), [], "without the guesses the picker keeps its other start");

    // The second line of the voice chat was guessed to be the one who recorded, whom it can't hold.
    let lines = [line(10.0, 12.5, Some(person(2, "Jan"))), line(20.0, 22.5, Some(person(1, "Nico")))];
    let path = speakers::cache_for(dir.path(), &detail.summary.id, &detail.chunks);
    speakers::save(&path, &transcript::merge(&mic, &voice), &Guesses { lines: lines.to_vec() }).unwrap();
    let (jan, me) = ((Some(102), "Jan".to_owned()), (None, "Nico".to_owned()));
    assert_eq!(heard(&[(0.0, 60.0)], Some(&nico)), [me.clone(), jan.clone()], "in the order of their first line");
    assert_eq!(heard(&[(9.0, 30.0)], Some(&nico)), [jan], "Nico says nothing on the Mic there");
    assert_eq!(heard(&[(39.0, 45.0)], Some(&nico)), [me]);
    assert_eq!(heard(&[(39.0, 45.0)], None), [], "nobody is chosen in You are");
}
