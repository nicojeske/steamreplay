mod commands;
mod fireshare;
mod jobs;
mod media;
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
            commands::get_export_dir_override,
            commands::set_export_dir_override,
            commands::get_logged_clips,
            commands::get_recent_exports,
            commands::remove_recent_export,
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
            commands::list_uploaded_clips,
            commands::fireshare_review_states,
            commands::fireshare_clip_context,
            commands::fireshare_save_correction,
            commands::fireshare_revert_correction,
            commands::fireshare_set_reviewed,
            commands::fireshare_speakers,
            commands::fireshare_set_speaker_person,
            commands::open_review_clip,
            commands::open_review_clip_proxy,
        ])
        .constant("ORIGINAL_OPTS", media::export::ORIGINAL_OPTS)
        .constant("CROSSFADE_S", media::export::CROSSFADE_S)
}

#[cfg(debug_assertions)]
fn export_bindings(builder: &Builder<tauri::Wry>) {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/bindings.ts");
    builder.export(specta_typescript::Typescript::default(), path).expect("failed to export TypeScript bindings");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();
    #[cfg(debug_assertions)]
    export_bindings(&builder);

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
        .manage(media::MediaState::default())
        .manage(steamreplay_core::media::laughter::LaughState::default())
        .manage(jobs::publish::Publishing::default())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            app.manage(commands::init_preview(app.handle())?);
            commands::clean_export_cache();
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
            }
        });
}

#[cfg(all(test, debug_assertions))]
mod tests {
    /// Keeps `src/bindings.ts` current in `cargo test` without starting the app.
    #[test]
    fn export_bindings() {
        super::export_bindings(&super::specta_builder());
    }
}
