//! The people guessed inside ranges of a Recording, read from the caches the CLI left, through
//! `speakers::people_in`.

use std::path::Path;

use steamreplay_core::app::{SPEAKERS_CACHE_DIR, TRANSCRIPT_CACHE_DIR};
use steamreplay_core::speakers::{self, GuessedLine, Guesses, Person};
use steamreplay_core::transcript::{self, Segment, Transcript, Word};

const ID: &str = "115461900/bg/bg_1445790_20261015_210120";
const CHUNKS: (u32, u32) = (1, 4);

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
        segments: vec![Segment { start_s: 1.0, end_s: 3.0, text: model_word.to_owned(), words }],
    }
}

/// Places the transcript and, when given, its Speaker guesses under `root`.
fn place(root: &Path, t: &Transcript, guesses: Option<&[GuessedLine]>) {
    let (first, last) = CHUNKS;
    let path = transcript::cache_path(&root.join(TRANSCRIPT_CACHE_DIR), ID, first, last);
    transcript::save(&path, t).unwrap();
    if let Some(lines) = guesses {
        let path = speakers::cache_path(&root.join(SPEAKERS_CACHE_DIR), ID, first, last);
        speakers::save(&path, t, &Guesses { lines: lines.to_vec() }).unwrap();
    }
}

fn names(root: &Path, ranges: &[(f64, f64)]) -> Vec<String> {
    let (first, last) = CHUNKS;
    speakers::people_in(root, ID, first, last, ranges).into_iter().map(|p| p.name).collect()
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
    let found = speakers::people_in(dir.path(), ID, CHUNKS.0, CHUNKS.1, &[(0.0, 60.0)]);
    assert_eq!(found.iter().map(|p| p.tag_id).collect::<Vec<_>>(), [107]);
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
    let (first, last) = CHUNKS;
    let path = speakers::cache_path(&dir.path().join(SPEAKERS_CACHE_DIR), ID, first, last);
    speakers::save(&path, &old, &Guesses { lines: vec![line(10.0, 14.0, Some(person(1, "Nico")))] }).unwrap();
    // The transcript was made again with other words.
    transcript::save(
        &transcript::cache_path(&dir.path().join(TRANSCRIPT_CACHE_DIR), ID, first, last),
        &transcript("b"),
    )
    .unwrap();
    assert!(names(dir.path(), &[(0.0, 60.0)]).is_empty());
}
