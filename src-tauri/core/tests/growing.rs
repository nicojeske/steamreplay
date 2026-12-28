//! A Recording that is being written or trimmed: which chunks count, what happens to a chunk that is
//! gone when its turn comes, and that an analysis only does what an earlier one didn't.

mod common;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use steamreplay_core::error::AppError;
use steamreplay_core::media::audio::Gap;
use steamreplay_core::media::ffmpeg::FfmpegPaths;
use steamreplay_core::media::frames;
use steamreplay_core::media::laughter::{self, SoundCurves, model::Model, sounds};
use steamreplay_core::media::listen::Listen;
use steamreplay_core::media::pyramid;
use steamreplay_core::media::{self, Analysis};
use steamreplay_core::steam::locate::SteamAccount;
use steamreplay_core::steam::recordings::{SessionDetail, get_session};
use steamreplay_core::transcript::{self, Segment, Transcript, Word};
use steamreplay_testkit::nightcap::{self, Recording, Sound, Sounds, Spec};
use tokio_util::sync::CancellationToken;

const SEGMENT_S: usize = 3;
const BINS_PER_CHUNK: usize = SEGMENT_S * 100;

/// The Mix and one Track: a waveform is made of either.
const SOUNDS: [Listen; 2] = [Listen::Mix, Listen::Voice];

struct Fixture {
    dir: tempfile::TempDir,
    ffmpeg: FfmpegPaths,
    r: Recording,
}

impl Fixture {
    /// A Recording whose Mix is another one at every moment, and so is its Voice Track. `None` (with a note) without ffmpeg.
    fn new(chunks: u32) -> Option<Self> {
        let ffmpeg = common::ffmpeg_or_skip()?;
        let dir = tempfile::tempdir().unwrap();
        // Low, so that a fraction of a sample hardly matters, and its loudness another one in every bin.
        let game = "aevalsrc=exprs='(0.05+0.4*abs(sin(5.3*t+0.05*t*t)))*sin(2*PI*200*t)':s=48000";
        let voice = "aevalsrc=exprs='(0.05+0.4*abs(sin(3.7*t+0.07*t*t)))*sin(2*PI*150*t)':s=48000";
        let sounds = Sounds {
            game: Sound::Lavfi(game.into()),
            mic: Sound::Silence,
            voice: Sound::Lavfi(voice.into()),
            other: Sound::Silence,
        };
        let r = nightcap::make(&ffmpeg.ffmpeg, &dir.path().join("root"), Spec { chunks, sounds, ..Default::default() });
        Some(Self { dir, ffmpeg, r })
    }

    fn detail(&self) -> SessionDetail {
        let account =
            SteamAccount { account_id: "1".into(), recordings_root: self.dir.path().join("root"), export_dir: None };
        get_session(&[account], &HashMap::new(), &format!("1/bg/{}", self.r.folder), |utc| utc).unwrap()
    }

    fn cache(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    async fn try_waveform(&self, cache: &str, detail: &SessionDetail, listen: Listen) -> Result<Analysis, AppError> {
        let (cache, cancel) = (self.cache(cache), CancellationToken::new());
        media::analyze(&self.ffmpeg, &cache, detail, listen, Arc::new(|_| {}), &cancel).await
    }

    async fn waveform(&self, cache: &str, detail: &SessionDetail, listen: Listen) -> Vec<[f32; 3]> {
        self.try_waveform(cache, detail, listen).await.unwrap().pyramid.level0().to_vec()
    }

    /// Of each of [`SOUNDS`], all in one cache folder, as in the app.
    async fn waveforms(&self, cache: &str) -> [Vec<[f32; 3]>; 2] {
        let detail = self.detail();
        [self.waveform(cache, &detail, SOUNDS[0]).await, self.waveform(cache, &detail, SOUNDS[1]).await]
    }

    async fn sounds(&self, cache: &str, detail: &SessionDetail, model: &Arc<Model>) -> SoundCurves {
        let (id, inv) = (&detail.summary.id, &detail.chunks);
        let files = laughter::Files {
            laugh: laughter::cache_path(&self.cache(cache).join("laughter"), id, inv.first, inv.last),
            sounds: sounds::cache_path(&self.cache(cache).join("sounds"), id, inv.first, inv.last),
            read_at: detail.read_at,
        };
        let (dir, cancel) = (&detail.summary.dir, CancellationToken::new());
        let progress: media::ffmpeg::ProgressFn = Arc::new(|_| {});
        let made = laughter::analyze_sounds(
            &self.ffmpeg,
            dir,
            inv,
            3.0,
            Listen::Mix,
            &files,
            model.clone(),
            2,
            progress,
            &cancel,
        )
        .await;
        let made = made.unwrap();
        assert_eq!(files.load().expect("both files are there").laugh, made.laugh);
        made
    }

    /// Makes these chunks unreadable, so that an analysis that reads one can't succeed with the right result.
    fn spoil(&self, numbers: impl IntoIterator<Item = u32>) {
        for n in numbers {
            for stream in 0..6 {
                fs::write(self.r.chunk(stream, n), b"not a chunk").unwrap();
            }
        }
    }

    fn delete(&self, numbers: impl IntoIterator<Item = u32>) {
        for n in numbers {
            for stream in 0..6 {
                fs::remove_file(self.r.chunk(stream, n)).unwrap();
            }
        }
    }
}

/// The model of the laughter detection; `None` (with a note) where it wasn't fetched.
fn model() -> Option<Arc<Model>> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/models").join(laughter::MODEL_FILE);
    if !path.is_file() {
        eprintln!("{} missing, skipping", path.display());
        return None;
    }
    Some(Arc::new(Model::load(&path).unwrap()))
}

fn assert_close(got: &[f32], want: &[f32], tolerance: f32, what: &str) {
    assert_eq!(got.len(), want.len(), "{what}");
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        assert!((g - w).abs() <= tolerance, "{what}, value {i}: {g} instead of {w}");
    }
}

/// The same but for less than a sample: decodes that start at different chunks round their start
/// differently. So the last bin, where the sound ends midway, may have a sample more or less: only its
/// being there counts.
fn assert_same_bins(got: &[[f32; 3]], want: &[[f32; 3]]) {
    assert_eq!(got.len(), want.len());
    let whole = got.len() - 1;
    assert_close(got[..whole].as_flattened(), want[..whole].as_flattened(), 0.002, "waveform");
}

fn assert_same_sounds(got: &SoundCurves, want: &SoundCurves, from: usize) {
    for (got, want, what) in
        [(&got.laugh, &want.laugh, "laugh"), (&got.shout, &want.shout, "shout"), (&got.crash, &want.crash, "crash")]
    {
        assert_close(&got[from..], &want[from..], 0.01, what);
    }
}

#[test]
fn the_newest_chunk_of_a_recording_being_written_is_left_out() {
    let Some(f) = Fixture::new(4) else { return };
    let counted = || {
        let d = f.detail();
        (d.chunks.last, d.chunks.count, d.summary.duration_s)
    };
    f.r.set_recording();
    assert_eq!(counted(), (3, 3, 9.0));
    f.r.set_age(Duration::from_secs(1));
    assert_eq!(counted(), (3, 3, 9.0));
    f.r.set_age(Duration::from_secs(6));
    assert_eq!(counted(), (4, 4, 12.0));
}

#[tokio::test]
async fn the_analysis_of_a_recording_being_written_has_no_newest_chunk() {
    let Some(f) = Fixture::new(4) else { return };
    f.r.set_recording();
    // What isn't whole yet isn't even read.
    let newest = fs::read(f.r.chunk(1, 4)).unwrap();
    fs::write(f.r.chunk(1, 4), &newest[..newest.len() / 2]).unwrap();
    assert_eq!(f.waveform("live", &f.detail(), Listen::Mix).await.len(), 3 * BINS_PER_CHUNK);
    fs::write(f.r.chunk(1, 4), &newest).unwrap();
    f.r.set_age(Duration::from_secs(6));
    let all = f.waveform("live", &f.detail(), Listen::Mix).await;
    assert_same_bins(&all, &f.waveform("full", &f.detail(), Listen::Mix).await);
    assert!(all[3 * BINS_PER_CHUNK + 100..][..150].iter().all(|b| b[2] > 0.0), "the newest chunk has its sound");
}

#[tokio::test]
async fn a_chunk_that_vanished_is_silent_and_the_rest_goes_on() {
    let Some(f) = Fixture::new(6) else { return };
    let detail = f.detail();
    let whole = f.waveforms("whole").await;
    for (gone, name) in [(4..=4, "middle"), (1..=2, "start"), (6..=6, "end")] {
        let kept: Vec<_> = gone.clone().flat_map(|n| (0..6).map(move |s| (s, n))).collect();
        let kept: Vec<_> =
            kept.into_iter().map(|(s, n)| (f.r.chunk(s, n), fs::read(f.r.chunk(s, n)).unwrap())).collect();
        f.delete(gone.clone());
        for (listen, whole) in SOUNDS.into_iter().zip(&whole) {
            let bins = f.waveform(name, &detail, listen).await;
            assert_eq!(bins.len(), whole.len(), "{name}");
            for n in 1..=6u32 {
                // Away from the edges: the sound of a chunk doesn't start with its picture.
                let at = (n as usize - 1) * BINS_PER_CHUNK;
                let part = at + 50..at + BINS_PER_CHUNK - 50;
                if gone.contains(&n) {
                    assert!(bins[part].iter().all(|b| *b == [0.0; 3]), "{name}: chunk {n} is silent");
                } else {
                    assert_same_bins(&bins[part.clone()], &whole[part]);
                }
            }
        }
        kept.into_iter().for_each(|(path, data)| fs::write(path, data).unwrap());
    }
    f.delete(1..=6);
    let e = f.try_waveform("none", &detail, Listen::Mix).await.err().expect("nothing is left");
    assert!(matches!(e, AppError::NotFound(_)), "{e:?}");
}

#[tokio::test]
async fn the_waveform_of_new_footage_is_added_to_the_one_there_is() {
    let Some(f) = Fixture::new(5) else { return };
    f.waveforms("kept").await;
    f.r.append(2);
    let full = f.waveforms("full").await;
    f.spoil(2..=4); // The first one tells where the video starts, the fifth leads into the new ones.
    for (grown, full) in f.waveforms("kept").await.iter().zip(&full) {
        assert_eq!(grown.len(), 7 * BINS_PER_CHUNK);
        assert_same_bins(grown, full);
    }
}

#[tokio::test]
async fn trimmed_footage_goes_from_the_waveform_without_a_decode() {
    let Some(f) = Fixture::new(6) else { return };
    f.waveforms("kept").await;
    f.r.trim(2);
    let full = f.waveforms("full").await;
    f.spoil(3..=6);
    for (cut, full) in f.waveforms("kept").await.iter().zip(&full) {
        assert_eq!(cut.len(), 4 * BINS_PER_CHUNK);
        // A decoder that starts in the middle needs a moment, in the full one.
        assert_same_bins(&cut[50..], &full[50..]);
    }
}

#[tokio::test]
async fn a_recording_that_grew_and_was_trimmed_keeps_its_middle() {
    let Some(f) = Fixture::new(6) else { return };
    f.waveforms("kept").await;
    f.r.append(1);
    f.r.trim(2);
    let full = f.waveforms("full").await;
    f.spoil(4..=5);
    for (kept, full) in f.waveforms("kept").await.iter().zip(&full) {
        assert_same_bins(&kept[50..], &full[50..]);
    }
}

#[tokio::test]
async fn an_older_analysis_that_ends_late_leaves_the_newer_cache() {
    let Some(f) = Fixture::new(4) else { return };
    let before = f.detail();
    f.r.append(1);
    let grown = f.detail();
    for listen in SOUNDS {
        let newest = f.waveform("kept", &grown, listen).await;
        assert_eq!(f.waveform("kept", &before, listen).await.len(), 4 * BINS_PER_CHUNK);
        let cached = media::load_cached(&f.cache("kept"), &grown, listen).map(|a| a.pyramid.level0().to_vec());
        assert_eq!(cached, Some(newest), "{listen:?}");
    }
}

#[tokio::test]
async fn a_recording_that_lost_chunks_at_its_end_gets_the_shorter_analysis() {
    let Some(f) = Fixture::new(4) else { return };
    let state = media::MediaState::default();
    let before = f.detail();
    for listen in SOUNDS {
        let long = f.try_waveform("cache", &before, listen).await.unwrap();
        state.put(&listen.cache_id("x"), Arc::new(long));
    }
    f.delete([4]);
    let after = f.detail();
    for listen in SOUNDS {
        let short = f.try_waveform("cache", &after, listen).await.unwrap();
        state.put(&listen.cache_id("x"), Arc::new(short));
        let kept = state.get(&listen.cache_id("x"), None).map(|a| (a.first, a.last));
        assert_eq!(kept, Some((1, 3)), "{listen:?} in memory");
        let old = media::load_cached(&f.cache("cache"), &before, listen).map(|a| (a.first, a.last));
        assert_eq!(old, None, "{listen:?} on disk");
    }
}

#[tokio::test]
async fn a_chunk_missing_on_one_track_is_a_gap_of_that_track_only() {
    let Some(f) = Fixture::new(4) else { return };
    fs::remove_file(f.r.chunk(4, 2)).unwrap();
    let detail = f.detail();
    let gaps = async |listen| f.try_waveform("cache", &detail, listen).await.unwrap().gaps;
    assert_eq!(gaps(Listen::Voice).await, [Gap { start_s: 3.0, end_s: 6.0 }]);
    assert_eq!(gaps(Listen::Mix).await, []);
}

#[tokio::test]
async fn opened_again_each_sound_has_its_own_waveform_without_a_decode() {
    let Some(f) = Fixture::new(3) else { return };
    let made = f.waveforms("cache").await;
    f.spoil(1..=3);
    let detail = f.detail();
    let cached = |listen| media::load_cached(&f.cache("cache"), &detail, listen).map(|a| a.pyramid.level0().to_vec());
    assert_eq!(SOUNDS.map(cached), made.map(Some));
    assert_eq!(cached(Listen::Mic), None, "Mic was never read");
}

#[test]
fn a_mix_cached_before_there_were_waveforms_of_tracks_still_loads_and_is_no_tracks() {
    let Some(f) = Fixture::new(1) else { return };
    let (detail, dir) = (f.detail(), f.cache("cache"));
    // Its name then: the SHA-1 of the recording's id, and the chunks.
    let bins = vec![[-0.25, 0.5, 0.125]; BINS_PER_CHUNK];
    pyramid::save(&pyramid::cache_path(&dir, &detail.summary.id, 1, 1), &bins).unwrap();
    let cached = |listen| media::load_cached(&dir, &detail, listen).map(|a| a.pyramid.level0().to_vec());
    assert_eq!(cached(Listen::Mix), Some(bins));
    for track in [Listen::Game, Listen::Mic, Listen::Voice, Listen::Other] {
        assert_eq!(cached(track), None, "{track:?}");
    }
}

#[tokio::test]
async fn laughter_and_sounds_only_listen_to_what_is_new() {
    let (Some(f), Some(model)) = (Fixture::new(6), model()) else { return };
    f.sounds("kept", &f.detail(), &model).await;
    f.r.append(2);
    let full = f.sounds("full", &f.detail(), &model).await;
    f.spoil(2..=3);
    let grown = f.sounds("kept", &f.detail(), &model).await;
    assert_same_sounds(&grown, &full, 0);

    f.r.trim(3);
    f.spoil(4..=8);
    let cut = f.sounds("kept", &f.detail(), &model).await;
    assert_eq!(cut.laugh.len(), 11);
    for (now, before) in [(&cut.laugh, &full.laugh), (&cut.shout, &full.shout), (&cut.crash, &full.crash)] {
        assert_close(&now[2..], &before[11..20], 0.01, "9 s later");
        assert_eq!((now[0], now[1]), (now[2], now[2]), "the first window's score, as in a full run");
    }
}

fn transcript(words: &[(f64, f64, &str)]) -> Transcript {
    let segments = words
        .iter()
        .map(|&(start_s, end_s, text)| Segment {
            start_s,
            end_s,
            text: text.into(),
            words: vec![Word::new(start_s, end_s, text)],
            ..Default::default()
        })
        .collect();
    Transcript { model: steamreplay_core::asr::model_id(), duration_s: 18.0, speech_s: 3.0, segments }
}

fn transcript_path(f: &Fixture, detail: &SessionDetail) -> PathBuf {
    transcript::cache_path(&f.cache("transcript"), &detail.summary.id, detail.chunks.first, detail.chunks.last)
}

#[tokio::test]
async fn a_frame_sheet_shows_footage_that_went_while_it_was_made_as_missing() {
    let Some(f) = Fixture::new(4) else { return };
    let detail = f.detail();
    f.delete([1]);
    let (cancel, cache) = (CancellationToken::new(), f.cache("frames"));
    let sheet = frames::contact_sheet(None, &cache, &detail, 6.0, 12.0, 4, &cancel).await.unwrap();
    assert_eq!(sheet.tiles.iter().map(|t| t.missing).collect::<Vec<_>>(), [true, false, false, false]);
    // A Recording that is gone altogether is an error still, not a black sheet.
    fs::remove_dir_all(&detail.summary.dir).unwrap();
    assert!(frames::contact_sheet(None, &cache, &detail, 6.0, 9.0, 3, &cancel).await.is_err());
}

#[tokio::test]
async fn a_trimmed_recording_keeps_its_transcript_and_needs_no_model_for_it() {
    let Some(f) = Fixture::new(6) else { return };
    let words = [(1.0, 2.0, "gone"), (5.5, 6.5, "cut"), (7.0, 8.0, "stays"), (16.0, 17.0, "last")];
    transcript::save(&transcript_path(&f, &f.detail()), &transcript(&words)).unwrap();
    f.r.trim(2);
    f.spoil(3..=6);
    let (detail, no_models) = (f.detail(), f.cache("no models"));
    let path = transcript_path(&f, &detail);
    let cancel = CancellationToken::new();
    let t = transcript::transcribe(&detail, Listen::Mix, &path, None, Some(&no_models), 1, &cancel).await.unwrap();
    assert_eq!(t.segments, transcript(&[(1.0, 2.0, "stays"), (10.0, 11.0, "last")]).segments);
    assert_eq!(t.duration_s, 12.0);
    assert_eq!(transcript::load(&path), Some(t));
}

#[cfg(feature = "transcription")]
#[tokio::test]
async fn a_transcript_goes_on_shortly_before_the_new_footage() {
    let Some(f) = Fixture::new(8) else { return };
    if steamreplay_core::asr::find_asr_files(None).is_err() {
        eprintln!("ASR models missing (run `pnpm fetch-asr-model`), skipping");
        return;
    }
    let make = async |detail: &SessionDetail| {
        let path = transcript_path(&f, detail);
        transcript::transcribe(detail, Listen::Mix, &path, None, None, 2, &CancellationToken::new()).await.unwrap()
    };
    make(&f.detail()).await;
    f.r.append(2);
    // The VAD listens to 10 s before it.
    f.spoil(2..=3);
    let t = make(&f.detail()).await;
    assert_eq!((t.duration_s, t.segments.len()), (30.0, 0));
}
