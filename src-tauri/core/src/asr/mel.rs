//! The NeMo 128-bin log-mel features, as the reference made them: `onnx-asr` 0.13.0 computes them
//! with `NemoPreprocessorNumpy` (float64 FFT), not with its `nemo128.onnx` graph. The graph's
//! float32 STFT changes enough words of the int8 model that only this port matches the reference.
//! The mel filters are taken from `nemo128.onnx` (identical to the numpy preprocessor's).

use std::f64::consts::PI;
use std::path::Path;
use std::sync::Arc;

use realfft::num_complex::Complex;
use realfft::{RealFftPlanner, RealToComplex};
use tract_onnx::prelude::Framework;

use crate::error::{AppError, AppResult};

pub(super) const N_MELS: usize = 128;
const N_FFT: usize = 512;
const BINS: usize = N_FFT / 2 + 1;
const WIN_LENGTH: usize = 400;
const HOP: usize = 160;
const PREEMPH: f32 = 0.97;
/// 2^-24.
const LOG_ZERO_GUARD: f32 = 5.960_464_5e-8;

pub(super) struct Mel {
    /// Per mel bin: the first FFT bin with a weight and the weights from there.
    filters: Vec<(usize, Vec<f32>)>,
    /// numpy's `hanning(400)`, centred in 512.
    window: Vec<f64>,
    fft: Arc<dyn RealToComplex<f64>>,
}

impl Mel {
    pub fn load(nemo128: &Path) -> AppResult<Self> {
        let err = |e: String| AppError::Model(format!("{}: {e}", nemo128.display()));
        let proto = tract_onnx::onnx().proto_model_for_path(nemo128).map_err(|e| err(e.to_string()))?;
        let graph = proto.graph.ok_or_else(|| err("no graph".into()))?;
        let t = graph.initializer.iter().find(|t| t.name == "filters").ok_or_else(|| err("no mel filters".into()))?;
        let values: Vec<f32> = if t.raw_data.is_empty() {
            t.float_data.clone()
        } else {
            t.raw_data.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect()
        };
        if t.dims != [BINS as i64, N_MELS as i64] || values.len() != BINS * N_MELS {
            return Err(err(format!("mel filters of shape {:?}, expected [{BINS}, {N_MELS}]", t.dims)));
        }
        let filters = (0..N_MELS)
            .map(|m| {
                let column: Vec<f32> = (0..BINS).map(|k| values[k * N_MELS + m]).collect();
                let first = column.iter().position(|&w| w != 0.0).unwrap_or(0);
                let last = column.iter().rposition(|&w| w != 0.0).map_or(0, |i| i + 1);
                (first, column[first..last.max(first)].to_vec())
            })
            .collect();
        let pad = (N_FFT - WIN_LENGTH) / 2;
        let mut window = vec![0.0; N_FFT];
        for i in 0..WIN_LENGTH {
            // numpy: n = arange(1 - M, M, 2); 0.5 + 0.5 * cos(pi * n / (M - 1)).
            let n = (2 * i) as f64 + 1.0 - WIN_LENGTH as f64;
            window[pad + i] = 0.5 + 0.5 * (PI * n / (WIN_LENGTH - 1) as f64).cos();
        }
        Ok(Self { filters, window, fft: RealFftPlanner::<f64>::new().plan_fft_forward(N_FFT) })
    }

    /// Normalized features of `wave` as `[128, frames]` (mel-major) and the number of valid frames.
    /// `frames = len / 160 + 1`; the frames from the valid count on are zero.
    pub fn features(&self, wave: &[f32]) -> (Vec<f32>, usize, usize) {
        let n = wave.len();
        let mut padded = vec![0.0f32; n + N_FFT];
        for i in 0..n {
            let previous = if i == 0 { 0.0 } else { wave[i - 1] };
            padded[N_FFT / 2 + i] = wave[i] - PREEMPH * previous;
        }
        let frames = n / HOP + 1;
        let valid = n / HOP;
        let mut logmel = vec![0.0f32; N_MELS * frames];
        let (mut input, mut spectrum) = (self.fft.make_input_vec(), self.fft.make_output_vec());
        let mut scratch = self.fft.make_scratch_vec();
        let mut power = vec![0.0f32; BINS];
        for f in 0..frames {
            let frame = &padded[f * HOP..f * HOP + N_FFT];
            for ((x, &s), &w) in input.iter_mut().zip(frame).zip(&self.window) {
                *x = f64::from(s) * w;
            }
            self.fft.process_with_scratch(&mut input, &mut spectrum, &mut scratch).expect("fft sizes");
            for (p, c) in power.iter_mut().zip(&spectrum) {
                let a = magnitude(c) as f32;
                *p = a * a;
            }
            for (m, (first, weights)) in self.filters.iter().enumerate() {
                let mut sum = 0.0f32;
                for (p, w) in power[*first..].iter().zip(weights) {
                    sum += p * w;
                }
                logmel[m * frames + f] = (sum + LOG_ZERO_GUARD).ln();
            }
        }
        for row in logmel.chunks_exact_mut(frames) {
            let valid_row = &row[..valid];
            let mean = (valid_row.iter().map(|&x| f64::from(x)).sum::<f64>() as f32) / valid as f32;
            let var = (valid_row.iter().map(|&x| f64::from((x - mean) * (x - mean))).sum::<f64>() as f32)
                / (valid as f32 - 1.0);
            let scale = var.sqrt() + 1e-5;
            for (i, x) in row.iter_mut().enumerate() {
                *x = if i < valid { (*x - mean) / scale } else { 0.0 };
            }
        }
        (logmel, frames, valid)
    }
}

/// numpy's `abs` of a complex number.
fn magnitude(c: &Complex<f64>) -> f64 {
    c.re.hypot(c.im)
}
