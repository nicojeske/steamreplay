//! SteamReplay's Tauri-free core: Steam recording discovery and the media analysis.
//! The app and the CLI both build on it.

pub mod app;
pub mod asr;
pub mod clip_files;
pub mod context;
pub mod error;
pub mod fireshare_answer;
pub mod gag_video;
pub mod highlights;
pub mod ledger;
pub mod media;
pub mod signals;
pub mod speakers;
pub mod steam;
pub mod stored_ranges;
pub mod tracks;
pub mod transcript;
