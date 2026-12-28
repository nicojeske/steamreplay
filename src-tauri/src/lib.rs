mod clipboard;
mod commands;
mod fireshare;
mod jobs;
mod media;
mod open_file;
mod settings;

use tauri::{Manager, RunEvent};
use tauri_specta::{Builder, collect_commands};

fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::get_discovery_info,
            commands::list_accounts,
            commands::list_sessions,
            commands::get_highlight_counts,
            commands::get_session,
            commands::set_recordings_root_override,
            commands::get_diagnostics,
            commands::analyze_audio,
            commands::get_waveform,
            commands::analyze_clip_audio,
            commands::get_clip_waveform,
            commands::get_spikes,
            commands::analyze_laughter,
            commands::get_laughs,
            commands::get_laugh_curve,
            commands::cancel_job,
            commands::get_ffmpeg_info,
            commands::set_ffmpeg_dir,
            commands::get_preview_info,
            commands::preview_playhead,
            commands::preview_close,
            commands::preview_fallback,
            commands::get_preview_settings,
            commands::set_preview_settings,
            commands::clear_preview_cache,
            commands::default_export_path,
            commands::default_export_dir,
            commands::check_export_dir,
            commands::create_export_dir,
            commands::run_export_job,
            commands::get_export_capabilities,
            commands::get_export_prefs,
            commands::set_export_prefs,
            commands::get_loudness,
            commands::get_spike_params,
            commands::set_spike_params,
            commands::get_spike_defaults,
            commands::set_spike_defaults,
            commands::clear_spike_presets,
            commands::get_highlights,
            commands::get_exported_clips,
            commands::ignore_highlight,
            commands::start_gag,
            commands::rename_gag,
            commands::add_gag_member,
            commands::remove_gag_member,
            commands::delete_gag,
            commands::restore_gag,
            commands::ignore_rest_of_gag,
            commands::restore_highlight,
            commands::publish_highlight,
            commands::publish_gag_video,
            commands::undo_highlight_approve,
            commands::unapprove_highlight,
            commands::undo_unapprove_highlight,
            commands::discard_set_aside_clip,
            commands::get_track_volumes,
            commands::set_track_volumes,
            commands::get_export_dir_override,
            commands::set_export_dir_override,
            commands::get_logged_clips,
            commands::get_recent_exports,
            commands::remove_recent_export,
            commands::copy_file,
            commands::play_clip,
            commands::show_clip_in_folder,
            commands::show_in_folder,
            commands::copy_clip,
            commands::get_cache_sizes,
            commands::clear_caches,
            commands::updater_supported,
            commands::get_fireshare_config,
            commands::set_fireshare_config,
            commands::fireshare_check,
            commands::fireshare_connect_start,
            commands::fireshare_connect_wait,
            commands::fireshare_disconnect,
            commands::fireshare_options,
            commands::get_fireshare_game,
            commands::set_fireshare_game,
            commands::get_fireshare_last_people,
            commands::set_fireshare_last_people,
            commands::get_guessed_people,
            commands::get_you_are,
            commands::set_you_are,
            commands::fireshare_persons,
            commands::list_uploaded_clips,
            commands::fireshare_review_states,
            commands::fireshare_review_queue,
            commands::fireshare_clip_context,
            commands::fireshare_save_correction,
            commands::fireshare_revert_correction,
            commands::fireshare_set_reviewed,
            commands::fireshare_report_reviewing,
            commands::fireshare_leave_reviewing,
            commands::fireshare_speakers,
            commands::fireshare_set_speaker_person,
            commands::need_review_clips,
            commands::download_review_clip,
            commands::open_review_clip,
            commands::open_review_clip_proxy,
            commands::check_review_video,
        ])
        .constant("ORIGINAL_OPTS", media::export::ORIGINAL_OPTS)
        .constant("CROSSFADE_S", media::export::CROSSFADE_S)
        .constant("SILENT_PEAK", steamreplay_core::media::SILENT_PEAK)
}

/// Where the app and `cargo test` keep the frontend's bindings current.
#[cfg(debug_assertions)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/bindings.ts");

/// Writes `path` only when the bindings differ from it: Vite reloads every app running from this
/// worktree on any write, also in the middle of a UI check of another one.
#[cfg(debug_assertions)]
fn export_bindings(builder: &Builder<tauri::Wry>, path: &std::path::Path) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    // tauri-specta only writes to a file, so to a scratch one first. Its own per call, as tests run side by side.
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    let call = CALLS.fetch_add(1, Ordering::Relaxed);
    let scratch = std::env::temp_dir().join(format!("steamreplay-bindings-{}-{call}.ts", std::process::id()));
    builder.export(specta_typescript::Typescript::default(), &scratch).expect("failed to export TypeScript bindings");
    let fresh = std::fs::read(&scratch).expect("failed to read the exported bindings");
    let _ = std::fs::remove_file(&scratch);
    if std::fs::read(path).ok().as_ref() != Some(&fresh) {
        std::fs::write(path, fresh).expect("failed to write TypeScript bindings");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();
    #[cfg(debug_assertions)]
    export_bindings(&builder, BINDINGS.as_ref());

    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout))
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None }))
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .manage(clipboard::FileClipboard::default())
        .manage(media::MediaState::default())
        .manage(steamreplay_core::media::laughter::LaughState::default())
        .manage(jobs::publish::Publishing::default())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            app.manage(commands::init_preview(app.handle())?);
            commands::clean_export_cache();
            commands::clear_set_aside_clips();
            settings::import_legacy_recent_exports(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("replay", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(media::preview::protocol::handle(&app, request).await);
            });
        })
        .invoke_handler(builder.invoke_handler())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                // Kill running preview transcodes; child processes would outlive the app on Windows.
                app.state::<media::preview::PreviewState>().shutdown();
                app.state::<clipboard::FileClipboard>().close();
            }
        });
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};

    /// Keeps `src/bindings.ts` current in `cargo test` without starting the app.
    #[test]
    fn export_bindings() {
        super::export_bindings(&super::specta_builder(), super::BINDINGS.as_ref());
    }

    /// Every write makes Vite reload the apps that run from this worktree, even one that changes nothing.
    #[test]
    fn bindings_are_written_only_when_they_differ() {
        let path = std::env::temp_dir().join(format!("steamreplay-bindings-test-{}.ts", std::process::id()));
        let export = || super::export_bindings(&super::specta_builder(), &path);
        fs::write(&path, "stale").unwrap();
        export();
        let written = fs::read_to_string(&path).unwrap();
        assert!(written.contains("CROSSFADE_S"));

        let long_ago = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        File::options().write(true).open(&path).unwrap().set_modified(long_ago).unwrap();
        export();
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), long_ago);
        assert_eq!(fs::read_to_string(&path).unwrap(), written);
        fs::remove_file(&path).unwrap();
    }
}
