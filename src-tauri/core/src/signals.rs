//! A recording's signals: what the context pages, the overview and `scores` read besides the
//! words. Built from the cached curves and transcript each time; nothing here is cached.
//!
//! - Per second: laugh, shout and crash (the mn10 model's raw probability), loudness (short-term
//!   level over the rolling baseline in dB, the spike detector's default windows) and talk (words
//!   starting in that second).
//! - Percentiles within the recording over [`BIN_S`] bins: a bin's value is its max (talk: its
//!   word count), its percentile the share of the recording's bins below it. Bins in missing
//!   footage have neither.
//! - Events: top stretches of laugh, shout and crash (bins at or above [`TOP_PCT`], plus the
//!   recording's highest bin, since a recording under 100 bins never reaches that percentile), loudness spikes, markers, speech gaps and
//!   missing footage.

use crate::media::audio::{BINS_PER_S, Bin, Gap};
use crate::media::spikes::{self, SpikeParams};
use crate::steam::timeline::Marker;
use crate::transcript::Word;

/// Length of a percentile bin in seconds.
pub const BIN_S: usize = 10;
/// A laugh, shout or crash bin at or above this percentile is a top bin; so is the recording's
/// highest bin of that signal.
pub const TOP_PCT: f64 = 99.0;
/// The raw probability a top stretch must reach to be an event: the app's default laughter
/// threshold for laugh; shout and crash run lower on our footage (#15). Starting values.
pub const LAUGH_FLOOR: f32 = spikes::DEFAULT_LAUGH_THRESHOLD;
pub const SHOUT_FLOOR: f32 = 0.005;
pub const CRASH_FLOOR: f32 = 0.02;
/// A stretch without a word starting, this long or longer, is a speech gap.
pub const SPEECH_GAP_S: f64 = 30.0;

/// One per-second signal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Laugh,
    Shout,
    Crash,
    Loud,
    Talk,
}

impl Signal {
    pub const ALL: [Signal; 5] = [Signal::Laugh, Signal::Shout, Signal::Crash, Signal::Loud, Signal::Talk];

    /// `laugh`, `shout`, `crash`, `loud`, `talk`.
    pub fn name(self) -> &'static str {
        match self {
            Signal::Laugh => "laugh",
            Signal::Shout => "shout",
            Signal::Crash => "crash",
            Signal::Loud => "loud",
            Signal::Talk => "talk",
        }
    }

    /// The raw value a top stretch must reach; `None` for signals without top-stretch events.
    pub fn floor(self) -> Option<f32> {
        match self {
            Signal::Laugh => Some(LAUGH_FLOOR),
            Signal::Shout => Some(SHOUT_FLOOR),
            Signal::Crash => Some(CRASH_FLOOR),
            Signal::Loud | Signal::Talk => None,
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

/// What the signals are built from: the recording's cached curves and transcript.
pub struct Sources<'a> {
    pub duration_s: f64,
    /// The waveform's level-0 bins.
    pub level0: &'a [Bin],
    /// Missing footage, as the waveform's gaps.
    pub gaps: &'a [Gap],
    /// The 1 Hz curves of the mn10 pass.
    pub laugh: &'a [f32],
    pub shout: &'a [f32],
    pub crash: &'a [f32],
    pub words: &'a [&'a Word],
    /// The recording's markers inside the video.
    pub markers: &'a [Marker],
}

/// Something that happens at a time, for an event line.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A stretch of consecutive top bins of laugh, shout or crash, at its peak second.
    Top { signal: Signal, at_s: f64, pct: f64, raw: f32, len_s: f64 },
    /// A loudness spike at its peak, `excess_db` over the local level.
    Loud { at_s: f64, excess_db: f32, len_s: f64 },
    /// A Steam marker: its `type` and title.
    Marker { at_s: f64, kind: String, title: String },
    /// No word starts for `len_s` (footage only).
    NoSpeech { at_s: f64, len_s: f64 },
    /// Missing footage.
    NoFootage { at_s: f64, len_s: f64 },
}

impl Event {
    pub fn at_s(&self) -> f64 {
        match self {
            Event::Top { at_s, .. }
            | Event::Loud { at_s, .. }
            | Event::Marker { at_s, .. }
            | Event::NoSpeech { at_s, .. }
            | Event::NoFootage { at_s, .. } => *at_s,
        }
    }
}

/// A recording's signals.
pub struct Signals {
    /// Per signal ([`Signal::index`]), one value per second.
    raw: [Vec<f32>; 5],
    /// Per second: inside missing footage.
    missing: Vec<bool>,
    /// Per signal, per bin: the bin's value and percentile; `None` in missing footage.
    bins: [Vec<Option<(f32, f64)>>; 5],
    gaps: Vec<Gap>,
    word_starts: Vec<f64>,
    spikes: Vec<spikes::Spike>,
    markers: Vec<Marker>,
    duration_s: f64,
}

impl Signals {
    pub fn new(src: &Sources) -> Self {
        let n = src.duration_s.max(0.0).ceil() as usize;
        let per_s = BINS_PER_S as usize;
        let missing: Vec<bool> =
            (0..n).map(|s| src.gaps.iter().any(|g| (g.start_s..g.end_s).contains(&(s as f64 + 0.5)))).collect();
        let curve = |c: &[f32]| (0..n).map(|s| c.get(s).copied().unwrap_or(0.0)).collect::<Vec<f32>>();

        let p = SpikeParams::default();
        let curves = spikes::curves(src.level0, p.short_ms, p.baseline_s);
        let slice = spikes::loudness_slice(&curves, 0, 0, src.level0.len());
        let loud: Vec<f32> = (0..n)
            .map(|s| {
                let maxes = slice.get(s * per_s * 2..((s + 1) * per_s * 2).min(slice.len())).unwrap_or(&[]);
                maxes.iter().skip(1).step_by(2).copied().fold(f32::NEG_INFINITY, f32::max).max(-100.0)
            })
            .collect();

        let mut word_starts: Vec<f64> = src.words.iter().map(|w| w.start_s).collect();
        word_starts.sort_by(f64::total_cmp);
        let mut talk = vec![0.0f32; n];
        for &t in &word_starts {
            if let Some(v) = talk.get_mut(t.max(0.0) as usize) {
                *v += 1.0;
            }
        }

        let raw = [curve(src.laugh), curve(src.shout), curve(src.crash), loud, talk];
        let bins = std::array::from_fn(|i| {
            let signal = Signal::ALL[i];
            percentiles(&raw[i], &missing, signal == Signal::Talk)
        });
        let mut markers = src.markers.to_vec();
        markers.sort_by(|a, b| a.video_time_s.total_cmp(&b.video_time_s));
        Self {
            raw,
            missing,
            bins,
            gaps: src.gaps.to_vec(),
            word_starts,
            spikes: spikes::regions(&curves, &p),
            markers,
            duration_s: src.duration_s,
        }
    }

    /// The recording's length in seconds.
    pub fn duration_s(&self) -> f64 {
        self.duration_s
    }

    /// One value per second from the recording's start.
    pub fn raw(&self, s: Signal) -> &[f32] {
        &self.raw[s.index()]
    }

    /// Whether `second` lies in missing footage.
    pub fn is_missing(&self, second: usize) -> bool {
        self.missing.get(second).copied().unwrap_or(true)
    }

    /// The number of [`BIN_S`] bins (the last one may be short).
    pub fn bin_count(&self) -> usize {
        self.bins[0].len()
    }

    /// Bin `bin`'s value (max; talk: word count); `None` in missing footage or past the end.
    pub fn bin_value(&self, s: Signal, bin: usize) -> Option<f32> {
        self.bins[s.index()].get(bin).copied().flatten().map(|(v, _)| v)
    }

    /// Bin `bin`'s percentile within the recording (0 to under 100); `None` in missing footage or past the end.
    pub fn percentile(&self, s: Signal, bin: usize) -> Option<f64> {
        self.bins[s.index()].get(bin).copied().flatten().map(|(_, p)| p)
    }

    /// Second `second`'s raw value and the percentile of its [`BIN_S`] bin; `None` in missing
    /// footage or past the end.
    pub fn at_second(&self, s: Signal, second: usize) -> Option<(f32, f64)> {
        if self.is_missing(second) {
            return None;
        }
        let raw = *self.raw[s.index()].get(second)?;
        Some((raw, self.percentile(s, second / BIN_S)?))
    }

    /// Missing footage, in time order.
    pub fn gaps(&self) -> &[Gap] {
        &self.gaps
    }

    /// Speech gaps as `(start_s, len_s)`: stretches of footage of [`SPEECH_GAP_S`] or more in
    /// which no word starts, measured from one word's start to the next (and from the start to the
    /// first word, and from the last word to the end). Missing footage splits a stretch.
    pub fn speech_gaps(&self) -> Vec<(f64, f64)> {
        let mut bounds = vec![0.0];
        bounds.extend(self.word_starts.iter().copied().filter(|t| (0.0..self.duration_s).contains(t)));
        bounds.push(self.duration_s);
        let mut out = Vec::new();
        for pair in bounds.windows(2) {
            let (start, to) = (pair[0], pair[1]);
            let mut from = start;
            for g in self.gaps.iter().filter(|g| g.end_s > start && g.start_s < to) {
                if g.start_s > from {
                    out.push((from, g.start_s - from));
                }
                from = g.end_s;
            }
            if to > from {
                out.push((from, to - from));
            }
        }
        out.retain(|&(_, len)| len >= SPEECH_GAP_S);
        out
    }

    /// Every event, in time order.
    pub fn events(&self) -> Vec<Event> {
        let mut out = Vec::new();
        for signal in [Signal::Laugh, Signal::Shout, Signal::Crash] {
            out.extend(self.top_stretches(signal));
        }
        out.extend(self.spikes.iter().map(|s| Event::Loud {
            at_s: s.peak_s,
            excess_db: s.peak_excess_db,
            len_s: s.end_s - s.start_s,
        }));
        out.extend(self.markers.iter().map(|m| Event::Marker {
            at_s: m.video_time_s,
            kind: m.kind.clone(),
            title: m.title.clone(),
        }));
        out.extend(self.speech_gaps().into_iter().map(|(at_s, len_s)| Event::NoSpeech { at_s, len_s }));
        out.extend(self.gaps.iter().map(|g| Event::NoFootage { at_s: g.start_s, len_s: g.end_s - g.start_s }));
        out.sort_by(|a, b| a.at_s().total_cmp(&b.at_s()));
        out
    }

    /// Runs of consecutive bins at or above [`TOP_PCT`] whose max reaches the signal's floor.
    fn top_stretches(&self, signal: Signal) -> Vec<Event> {
        let floor = signal.floor().unwrap_or(f32::INFINITY);
        let highest = self.bins[signal.index()].iter().flatten().map(|&(v, _)| v).reduce(f32::max);
        let top = |b: usize| {
            self.bins[signal.index()][b].is_some_and(|(v, p)| (p >= TOP_PCT || Some(v) == highest) && v >= floor)
        };
        let raw = self.raw(signal);
        let mut out = Vec::new();
        let mut b = 0;
        while b < self.bin_count() {
            if !top(b) {
                b += 1;
                continue;
            }
            let start = b;
            while b < self.bin_count() && top(b) {
                b += 1;
            }
            let seconds = (start * BIN_S..(b * BIN_S).min(raw.len())).filter(|&s| !self.missing[s]);
            let peak = seconds.fold(None::<usize>, |best, s| match best {
                Some(p) if raw[p] >= raw[s] => Some(p),
                _ => Some(s),
            });
            let Some(peak) = peak else { continue };
            let pct = (start..b).filter_map(|i| self.percentile(signal, i)).fold(0.0, f64::max);
            out.push(Event::Top {
                signal,
                at_s: peak as f64,
                pct,
                raw: raw[peak],
                len_s: ((b - start) * BIN_S) as f64,
            });
        }
        out
    }
}

/// Per bin: `(value, percentile)`, `None` where every second is missing. `sum` adds the seconds
/// up instead of taking their max.
fn percentiles(raw: &[f32], missing: &[bool], sum: bool) -> Vec<Option<(f32, f64)>> {
    let values: Vec<Option<f32>> = raw
        .chunks(BIN_S)
        .zip(missing.chunks(BIN_S))
        .map(|(v, m)| {
            let present = v.iter().zip(m).filter(|&(_, &m)| !m).map(|(v, _)| *v);
            if sum {
                let mut any = false;
                let total = present.inspect(|_| any = true).sum::<f32>();
                any.then_some(total)
            } else {
                present.reduce(f32::max)
            }
        })
        .collect();
    let mut sorted: Vec<f32> = values.iter().flatten().copied().collect();
    sorted.sort_by(f32::total_cmp);
    let count = sorted.len() as f64;
    values.into_iter().map(|v| v.map(|v| (v, 100.0 * sorted.partition_point(|x| *x < v) as f64 / count))).collect()
}
