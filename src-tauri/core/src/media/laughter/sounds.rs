//! The `sounds` cache: a recording's shout and crash curves from the same mn10 pass as its
//! laughter curve (M3). The laughter file keeps its own format, so the app reads it unchanged.
//!
//! Layout (little endian): `SRSO`, format version `u16`, class-group version `u16`, model id (16
//! bytes), length `u32`, then that many shout values and that many crash values as `f32`.

use std::path::{Path, PathBuf};

use super::{SoundCurves, model_id};
use crate::error::AppResult;
use crate::steam::recordings::{ReadAt, SessionDetail};

const MAGIC: &[u8; 4] = b"SRSO";
const VERSION: u16 = 1;
/// Bump when the classes behind shout or crash change (`model::SHOUT_CLASSES`, `CRASH_CLASSES`).
pub const CLASS_GROUPS_VERSION: u16 = 1;
const HEADER_LEN: usize = 4 + 2 + 2 + 16 + 4;

/// The shout and crash curves, one value per second from the recording's start.
#[derive(Debug, Clone, PartialEq)]
pub struct Sounds {
    pub shout: Vec<f32>,
    pub crash: Vec<f32>,
}

impl From<&SoundCurves> for Sounds {
    fn from(c: &SoundCurves) -> Self {
        Self { shout: c.shout.clone(), crash: c.crash.clone() }
    }
}

pub fn cache_path(dir: &Path, session_id: &str, first: u32, last: u32) -> PathBuf {
    super::super::pyramid::cache_path(dir, session_id, first, last)
}

/// The sounds cache of a recording in `dir`, for the sound they are found in.
pub fn cache_file(dir: &Path, detail: &SessionDetail) -> PathBuf {
    super::cache_file(dir, detail)
}

fn encode(s: &Sounds, model: &[u8], class_groups: u16) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER_LEN + s.shout.len() * 8);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    out.extend_from_slice(&class_groups.to_le_bytes());
    out.extend_from_slice(model);
    out.extend_from_slice(&(s.shout.len() as u32).to_le_bytes());
    for v in s.shout.iter().chain(&s.crash) {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// `None` for anything but a complete file of this version, model and class groups.
fn decode(data: &[u8]) -> Option<Sounds> {
    let h = data.get(..HEADER_LEN)?;
    if &h[..4] != MAGIC
        || u16::from_le_bytes([h[4], h[5]]) != VERSION
        || u16::from_le_bytes([h[6], h[7]]) != CLASS_GROUPS_VERSION
        || &h[8..24] != model_id()
    {
        return None;
    }
    let len = u32::from_le_bytes(h[24..28].try_into().ok()?) as usize;
    let body = &data[HEADER_LEN..];
    if body.len() != len * 8 {
        return None;
    }
    let values: Vec<f32> = body.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
    let (shout, crash) = values.split_at(len);
    Some(Sounds { shout: shout.to_vec(), crash: crash.to_vec() })
}

/// The cached curves; a missing, old or broken file gives `None` (run again).
pub fn load(path: &Path) -> Option<Sounds> {
    let data = std::fs::read(path).ok()?;
    let sounds = decode(&data);
    if sounds.is_none() {
        log::info!("ignoring old or unreadable sounds cache {}", path.display());
    }
    sounds
}

pub fn save(path: &Path, sounds: &Sounds) -> AppResult<()> {
    save_read_at(path, sounds, ReadAt::now())
}

pub(super) fn save_read_at(path: &Path, sounds: &Sounds, read_at: ReadAt) -> AppResult<()> {
    super::super::pyramid::write_cache(path, &encode(sounds, model_id(), CLASS_GROUPS_VERSION), read_at)
}

/// A file that is not a usable cache.
#[derive(Debug, Clone, Copy)]
pub enum Damage {
    /// Written by another model.
    OtherModel,
    /// Written for other class groups.
    OtherClassGroups,
    /// Cut short.
    Truncated,
}

/// Writes a file [`load`] refuses, for tests of the old and broken cases.
pub fn save_damaged(path: &Path, sounds: &Sounds, damage: Damage) -> AppResult<()> {
    let data = match damage {
        Damage::OtherModel => encode(sounds, &[b'0'; 16], CLASS_GROUPS_VERSION),
        Damage::OtherClassGroups => encode(sounds, model_id(), CLASS_GROUPS_VERSION + 1),
        Damage::Truncated => {
            let mut d = encode(sounds, model_id(), CLASS_GROUPS_VERSION);
            d.truncate(d.len() - 3);
            d
        }
    };
    super::super::pyramid::write_cache(path, &data, ReadAt::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_refusals() {
        let dir = tempfile::tempdir().unwrap();
        let p = cache_path(dir.path(), "a/bg/x", 1, 9);
        let s = Sounds { shout: vec![0.25, 0.5], crash: vec![0.125, 0.0] };
        save(&p, &s).unwrap();
        assert_eq!(load(&p), Some(s.clone()));
        for d in [Damage::OtherModel, Damage::OtherClassGroups, Damage::Truncated] {
            save_damaged(&p, &s, d).unwrap();
            assert_eq!(load(&p), None, "{d:?}");
        }
    }
}
