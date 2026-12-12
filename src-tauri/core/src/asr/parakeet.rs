//! Parakeet TDT 0.6b v3 (int8) on one chunk of speech, as `onnx-asr` 0.13.0 runs it: the NeMo
//! 128-bin log-mel features, the encoder, then the TDT greedy decode over the decoder/joint graph.

use std::path::Path;

use ort::session::Session;
use ort::value::TensorRef;

use super::mel::{Mel, N_MELS};
use super::runtime::{model_err, session};
use crate::error::{AppError, AppResult};

/// Seconds per encoder frame: 10 ms mel hop × subsampling 8.
pub(super) const FRAME_S: f64 = 0.08;
/// Tokens emitted on one frame before the decode moves on regardless.
const MAX_TOKENS_PER_STEP: usize = 10;
/// The decoder's LSTM state: `[2, 1, 640]`.
const STATE: usize = 2 * 640;
const ENCODER_DIM: usize = 1024;

/// A token of the vocabulary and the encoder frames it starts and ends on.
pub(super) struct Token {
    pub id: usize,
    pub start: usize,
    pub end: usize,
}

pub(super) struct Parakeet {
    mel: Mel,
    encoder: Session,
    decoder: Session,
    /// Token texts with the word-boundary marker `▁` as a space.
    pub vocab: Vec<String>,
    blank: usize,
}

impl Parakeet {
    /// Loads the files of the Parakeet folder; the encoder uses `threads`.
    pub fn load(dir: &Path, threads: usize) -> AppResult<Self> {
        let vocab = read_vocab(&dir.join("vocab.txt"))?;
        let blank = vocab
            .iter()
            .position(|t| t == "<blk>")
            .ok_or_else(|| AppError::Model("ASR vocabulary has no <blk> token".into()))?;
        Ok(Self {
            mel: Mel::load(&dir.join("nemo128.onnx"))?,
            encoder: session(&dir.join("encoder-model.int8.onnx"), threads)?,
            decoder: session(&dir.join("decoder_joint-model.int8.onnx"), 1)?,
            vocab,
            blank,
        })
    }

    /// The tokens of one chunk of 16 kHz speech.
    pub fn recognize(&mut self, wave: &[f32]) -> AppResult<Vec<Token>> {
        let (frames, len) = self.encode(wave)?;
        self.decode(&frames, len)
    }

    /// Encoder output as `len` frames of [`ENCODER_DIM`] values, frame-major.
    fn encode(&mut self, wave: &[f32]) -> AppResult<(Vec<f32>, usize)> {
        let (features, frames, valid) = self.mel.features(wave);
        let features_lens = [valid as i64];
        let shape = [1, N_MELS, frames];

        let err = model_err("ASR encoder");
        let signal = TensorRef::from_array_view((shape, &features[..])).map_err(&err)?;
        let length = TensorRef::from_array_view(([1usize], &features_lens[..])).map_err(&err)?;
        let out = self.encoder.run(ort::inputs!["audio_signal" => signal, "length" => length]).map_err(&err)?;
        let (shape, encoded) = out["outputs"].try_extract_tensor::<f32>().map_err(&err)?;
        let (dim, t) = (shape[1] as usize, shape[2] as usize);
        if dim != ENCODER_DIM {
            return Err(AppError::Model(format!("ASR encoder: {dim} features per frame, expected {ENCODER_DIM}")));
        }
        let len = out["encoded_lengths"].try_extract_tensor::<i64>().map_err(&err)?.1[0] as usize;
        // `[1, 1024, T]` → frame-major `[T, 1024]`.
        let mut frames = vec![0.0; t * dim];
        for d in 0..dim {
            for (f, v) in encoded[d * t..(d + 1) * t].iter().enumerate() {
                frames[f * dim + d] = *v;
            }
        }
        Ok((frames, len.min(t)))
    }

    /// TDT greedy decode: per frame, the joint's best token and best duration; the duration index
    /// is the number of frames to move on. The decoder state only advances on a real token.
    fn decode(&mut self, frames: &[f32], len: usize) -> AppResult<Vec<Token>> {
        let err = model_err("ASR decoder");
        let vocab_len = self.vocab.len();
        let mut state = (vec![0.0f32; STATE], vec![0.0f32; STATE]);
        let mut tokens: Vec<Token> = Vec::new();
        let (mut t, mut emitted) = (0usize, 0usize);
        while t < len {
            let frame = &frames[t * ENCODER_DIM..(t + 1) * ENCODER_DIM];
            let target = [tokens.last().map_or(self.blank, |k| k.id) as i32];
            let target_length = [1i32];
            let out = self
                .decoder
                .run(ort::inputs![
                    "encoder_outputs" => TensorRef::from_array_view(([1usize, ENCODER_DIM, 1], frame)).map_err(&err)?,
                    "targets" => TensorRef::from_array_view(([1usize, 1], &target[..])).map_err(&err)?,
                    "target_length" => TensorRef::from_array_view(([1usize], &target_length[..])).map_err(&err)?,
                    "input_states_1" => TensorRef::from_array_view(([2usize, 1, 640], &state.0[..])).map_err(&err)?,
                    "input_states_2" => TensorRef::from_array_view(([2usize, 1, 640], &state.1[..])).map_err(&err)?,
                ])
                .map_err(&err)?;
            let logits = out["outputs"].try_extract_tensor::<f32>().map_err(&err)?.1;
            let token = argmax(&logits[..vocab_len]);
            let step = argmax(&logits[vocab_len..]);
            if token != self.blank {
                state.0.copy_from_slice(out["output_states_1"].try_extract_tensor::<f32>().map_err(&err)?.1);
                state.1.copy_from_slice(out["output_states_2"].try_extract_tensor::<f32>().map_err(&err)?.1);
                tokens.push(Token { id: token, start: t, end: t + step });
                emitted += 1;
            }
            if step > 0 {
                t += step;
                emitted = 0;
            } else if token == self.blank || emitted == MAX_TOKENS_PER_STEP {
                t += 1;
                emitted = 0;
            }
        }
        Ok(tokens)
    }
}

/// The first index of the largest value, like numpy's `argmax`.
fn argmax(v: &[f32]) -> usize {
    let mut best = 0;
    for (i, &x) in v.iter().enumerate() {
        if x > v[best] {
            best = i;
        }
    }
    best
}

/// `vocab.txt`: one `<token> <id>` per line, ids from 0 in order.
fn read_vocab(path: &Path) -> AppResult<Vec<String>> {
    let text = std::fs::read_to_string(path).map_err(|e| AppError::Model(format!("{}: {e}", path.display())))?;
    let mut vocab = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let parsed = line.split_once(' ').and_then(|(t, id)| id.parse::<usize>().ok().map(|id| (t, id)));
        match parsed {
            Some((token, id)) if id == vocab.len() => vocab.push(token.replace('\u{2581}', " ")),
            _ => return Err(AppError::Model(format!("{} line {}: not `<token> <id>`", path.display(), i + 1))),
        }
    }
    Ok(vocab)
}
