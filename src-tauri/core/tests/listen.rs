//! Which streams the analyses hear, on Nightcap's six-stream Recording with its own tone per Track.

mod common;

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use steamreplay_core::media;
use steamreplay_core::media::audio::{Block, stream_placed};
use steamreplay_core::media::ffmpeg::FfmpegPaths;
use steamreplay_core::media::laughter::{self, Files, model::Model};
use steamreplay_core::media::listen::Listen;
use steamreplay_core::media::spikes::DEFAULT_LAUGH_THRESHOLD;
use steamreplay_core::steam::locate::SteamAccount;
use steamreplay_core::steam::recordings::{SessionDetail, get_session};
use steamreplay_testkit::nightcap::{self, Recording, SAMPLE_RATE, Sound, Sounds, Spec, Track, level_db};
use tokio_util::sync::CancellationToken;

fn detail(root: &Path, r: &Recording) -> SessionDetail {
    let account = SteamAccount { account_id: "x".into(), recordings_root: root.to_owned(), export_dir: None };
    let detail = get_session(&[account], &HashMap::new(), &format!("x/bg/{}", r.folder), |utc| utc).unwrap();
    SessionDetail { separate_tracks: true, ..detail }
}

/// What an analysis of `listen` gets to hear, from video time 0 on.
async fn heard(ff: &FfmpegPaths, d: &SessionDetail, listen: Listen) -> Vec<f32> {
    let (tx, mut rx) = tokio::sync::mpsc::channel(16);
    let mut out = Vec::new();
    let cancel = CancellationToken::new();
    let decode = async {
        stream_placed(ff, &d.summary.dir, &d.chunks, 3.0, listen, d.chunks.first, SAMPLE_RATE, None, &tx, &cancel)
            .await
            .unwrap();
        drop(tx);
    };
    let collect = async {
        let mut pos = 0i64;
        while let Some(block) = rx.recv().await {
            match block {
                Block::Run(at) => pos = at,
                Block::Samples(v) => {
                    out.resize(out.len().max((pos + v.len() as i64).max(0) as usize), 0.0);
                    for (i, s) in v.iter().enumerate() {
                        if let Ok(at) = usize::try_from(pos + i as i64) {
                            out[at] = *s;
                        }
                    }
                    pos += v.len() as i64;
                }
            }
        }
    };
    tokio::join!(decode, collect);
    out
}

/// The Tracks whose tone is in `samples`, at the level it has on its Track.
fn tones(samples: &[f32]) -> Vec<Track> {
    let there = |track: &Track| {
        let level = level_db(samples, track.tone_hz());
        assert!((-19.0..-17.0).contains(&level) || level < -60.0, "{track:?}: {level} dB");
        level > -60.0
    };
    Track::ALL.into_iter().filter(there).collect()
}

#[tokio::test]
async fn each_sound_has_its_own_tracks_and_no_others() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    // Trimmed already: the chunks' own times start at 30 s.
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { first_chunk: 11, chunks: 4, ..Default::default() });
    let d = detail(dir.path(), &r);
    for (listen, tracks) in [
        (Listen::Mix, &Track::ALL[..]),
        (Listen::Game, &[Track::Game]),
        (Listen::Mic, &[Track::Mic]),
        (Listen::Voice, &[Track::Voice]),
        (Listen::Other, &[Track::Other]),
        (Listen::MicAndVoice, &[Track::Mic, Track::Voice]),
    ] {
        let samples = heard(&ff, &d, listen).await;
        // The middle: the tones neither start nor end there.
        assert_eq!(tones(&samples[SAMPLE_RATE as usize..11 * SAMPLE_RATE as usize]), tracks, "{listen:?}");
    }
}

/// Heard only in second `at`.
fn beep(at: u32) -> Sound {
    Sound::Lavfi(format!("aevalsrc='0.5*sin(2*PI*440*t)*between(t,{at},{at}+1)':s=48000"))
}

#[tokio::test]
async fn the_waveform_of_a_track_has_its_own_sound_and_no_others() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let sounds = Sounds { game: beep(1), mic: beep(3), voice: beep(5), other: beep(7) };
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 3, sounds, ..Default::default() });
    let d = detail(dir.path(), &r);
    // One folder for all, as in the app.
    let cache = dir.path().join("cache");
    for (listen, beeps) in [
        (Listen::Mix, &[1, 3, 5, 7][..]),
        (Listen::Game, &[1]),
        (Listen::Mic, &[3]),
        (Listen::Voice, &[5]),
        (Listen::Other, &[7]),
    ] {
        let a = media::analyze(&ff, &cache, &d, listen, Arc::new(|_| {}), &CancellationToken::new()).await.unwrap();
        // The middle half of each second: the sound starts a little after the picture.
        let loud = |s: &usize| a.pyramid.level0()[s * 100 + 25..s * 100 + 75].iter().all(|b| b[1] > 0.1);
        assert_eq!((0..9).filter(loud).collect::<Vec<_>>(), beeps, "{listen:?}");
    }
}

#[tokio::test]
async fn a_chunk_missing_on_one_track_is_a_gap_in_the_sum_and_the_rest_stays_in_place() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 6, ..Default::default() });
    std::fs::remove_file(r.chunk(Track::Voice.stream(), 3)).unwrap();
    let samples = heard(&ff, &detail(dir.path(), &r), Listen::MicAndVoice).await;
    let second = |s: usize| &samples[s * SAMPLE_RATE as usize..(s + 1) * SAMPLE_RATE as usize];
    assert_eq!(tones(second(3)), [Track::Mic, Track::Voice]);
    assert_eq!(tones(second(7)), []);
    assert_eq!(tones(second(12)), [Track::Mic, Track::Voice]);
}

/// 9 s that the model takes for laughter (0.055): bouts of 1.4 s, each of `ha`s at 5.5 a second. A `ha` is a buzz
/// that falls in pitch from 550 Hz, then breath noise; the filters make it an open vowel.
fn laugh() -> Sound {
    let bout = "mod(t,1.4)";
    let ha = format!("mod({bout}*5.5,1)");
    let voiced = format!("lt({ha},0.5)*sin(PI*{ha}/0.5)");
    let breath = format!("gte({ha},0.5)*sin(PI*({ha}-0.5)/0.5)");
    let phase = format!("(550*{bout}-75*{bout}*{bout}+6*sin(2*PI*5.5*{bout})/6.283)");
    let buzz = format!("{voiced}*(pow(1-mod({phase},1),3)-0.25)");
    let noise = format!("0.12*{breath}*(random(0)-0.5)+0.03*{voiced}*(random(1)-0.5)");
    let vowel = "equalizer=f=800:t=h:w=150:g=22,equalizer=f=1250:t=h:w=180:g=18,equalizer=f=2800:t=h:w=300:g=14,\
                 equalizer=f=3700:t=h:w=400:g=8,lowpass=f=7000,highpass=f=150,volume=0.35,alimiter=limit=0.7";
    Sound::Lavfi(format!("aevalsrc='(1-0.4*{bout}/1.4)*({buzz}+{noise})':s=48000:d=9,{vowel}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn laughter_is_found_on_mic_and_voice_but_not_on_other() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let Ok(model) = steamreplay_core::app::find_model(laughter::MODEL_FILE, None) else {
        return eprintln!("the laughter model is missing (run `pnpm fetch-model`), skipping");
    };
    let model = Arc::new(Model::load(&model).unwrap());
    let quiet = || Sounds { game: Sound::Silence, mic: Sound::Silence, voice: Sound::Silence, other: Sound::Silence };
    for (n, (on, sounds)) in [
        ("Mic", Sounds { mic: laugh(), ..quiet() }),
        ("Voice", Sounds { voice: laugh(), ..quiet() }),
        ("Other", Sounds { other: laugh(), ..quiet() }),
    ]
    .into_iter()
    .enumerate()
    {
        let dir = tempfile::tempdir().unwrap();
        let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { appid: n as u32 + 1, sounds, ..Default::default() });
        let d = detail(dir.path(), &r);
        let peak = async |listen: Listen| {
            let (dir, progress, cancel) = (&d.summary.dir, Arc::new(|_| {}), CancellationToken::new());
            let cache = tempfile::tempdir().unwrap();
            let files = Files {
                laugh: cache.path().join("laugh/x"),
                sounds: cache.path().join("sounds/x"),
                read_at: d.read_at,
            };
            let model = model.clone();
            let made =
                laughter::analyze_sounds(&ff, dir, &d.chunks, 3.0, listen, &files, model, 2, progress, &cancel).await;
            made.unwrap().laugh.into_iter().fold(0.0, f32::max)
        };
        let (mix, own) = (peak(Listen::Mix).await, peak(Listen::for_sounds(&d)).await);
        assert!(mix > DEFAULT_LAUGH_THRESHOLD, "the Mix has the laugh on {on}: {mix}");
        assert_eq!(own > DEFAULT_LAUGH_THRESHOLD, on != "Other", "{on}: {own}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_laughter_of_mic_and_voice_only_listens_to_what_is_new() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let Ok(model) = steamreplay_core::app::find_model(laughter::MODEL_FILE, None) else {
        return eprintln!("the laughter model is missing (run `pnpm fetch-model`), skipping");
    };
    let model = Arc::new(Model::load(&model).unwrap());
    let dir = tempfile::tempdir().unwrap();
    // The laugh is over after 9 s.
    let sounds = Sounds { mic: laugh(), voice: Sound::Tone(300.0), ..Default::default() };
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 6, sounds, ..Default::default() });
    let curve = async |cache: &str| {
        let d = detail(dir.path(), &r);
        let files = Files::of(&dir.path().join(cache), &d);
        let (inv, progress, cancel) = (&d.chunks, Arc::new(|_| {}), CancellationToken::new());
        let listen = Listen::for_sounds(&d);
        laughter::analyze_sounds(&ff, &d.summary.dir, inv, 3.0, listen, &files, model.clone(), 2, progress, &cancel)
            .await
            .unwrap()
            .laugh
    };
    curve("kept").await;
    r.append(2);
    let full = curve("full").await;
    for track in [Track::Mic, Track::Voice] {
        for n in 2..=3 {
            std::fs::write(r.chunk(track.stream(), n), b"not a chunk").unwrap();
        }
    }
    let grown = curve("kept").await;
    assert_eq!(grown.len(), full.len());
    for (i, (got, want)) in grown.iter().zip(&full).enumerate() {
        assert!((got - want).abs() <= 0.01, "second {i}: {got} instead of {want}");
    }
    assert!(grown.iter().any(|v| *v > DEFAULT_LAUGH_THRESHOLD));
}

#[tokio::test]
async fn a_tracks_reference_level_is_that_of_most_of_its_sound_not_of_one_bump() {
    let Some(ff) = common::ffmpeg_or_skip() else { return };
    let dir = tempfile::tempdir().unwrap();
    let lavfi = |source: &str| Sound::Lavfi(source.into());
    let sounds = Sounds {
        game: Sound::Silence,
        // Like speech: syllables at -30 dBFS with silence between the sentences, and one hit against the microphone.
        mic: lavfi(
            "aevalsrc='0.0316*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t,4),2.5)+0.8*sin(2*PI*180*t)*between(t,10.1,10.16)':s=48000",
        ),
        // A quiet tone: -40 dBFS.
        voice: lavfi("aevalsrc='0.01*sin(2*PI*440*t)':s=48000"),
        // Steady noise at about -70 dBFS: not silence, but hardly a sound either.
        other: lavfi("anoisesrc=r=48000:a=0.000316"),
    };
    let r = nightcap::make(&ff.ffmpeg, dir.path(), Spec { chunks: 10, sounds, ..Default::default() });
    let d = detail(dir.path(), &r);
    let cache = dir.path().join("cache");
    let meta = async |listen| {
        let a = media::analyze(&ff, &cache, &d, listen, Arc::new(|_| {}), &CancellationToken::new()).await.unwrap();
        a.meta()
    };

    let silent = meta(Listen::Game).await;
    assert_eq!((silent.peak, silent.reference_level), (0.0, 0.0));
    let tone = meta(Listen::Voice).await;
    assert!((0.009..0.012).contains(&tone.reference_level), "{}", tone.reference_level);
    let speech = meta(Listen::Mic).await;
    assert!(speech.peak > 0.5, "the bump: {}", speech.peak);
    assert!((0.025..0.04).contains(&speech.reference_level), "the speech: {}", speech.reference_level);
    let noise = meta(Listen::Other).await;
    assert!(noise.peak >= 1e-4 && noise.reference_level < 0.001, "{} {}", noise.peak, noise.reference_level);
}
