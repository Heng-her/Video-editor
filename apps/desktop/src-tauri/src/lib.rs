pub mod ai;
pub mod commands;
pub mod error;
pub mod ffmpeg;
pub mod security;
pub mod storage;

use ffmpeg::discovery::CapabilitiesState;
use ffmpeg::runner::JobRegistry;
use security::paths::AllowedPathsState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AllowedPathsState::default())
        .manage(CapabilitiesState::default())
        .manage(JobRegistry::default())
        .setup(|app| {
            let handle = app.handle();
            if let Ok(cache_root) = commands::resolve_default_cache_root(handle) {
                let allowed = handle.state::<AllowedPathsState>();
                if let Ok(registered) = allowed.register_cache_root(&cache_root) {
                    let _ = handle
                        .asset_protocol_scope()
                        .allow_directory(&registered, true);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::check_ffmpeg_capabilities,
            commands::get_media_cache_dirs,
            commands::authorize_media_paths,
            commands::file_exists,
            commands::get_file_stats,
            commands::probe_media_file,
            commands::generate_thumbnail,
            commands::generate_proxy,
            commands::cancel_media_task,
            commands::list_projects,
            commands::load_project_json,
            commands::save_project_json,
            commands::save_autosave_json,
            commands::load_recovery_json,
            commands::clear_recovery,
            commands::delete_project,
            commands::render_khmer_prototype_frame,
            commands::export_khmer_prototype_clip,
            commands::start_export,
            commands::verify_export_output,
            commands::check_ai_capabilities,
            commands::generate_subtitles,
            commands::save_subtitle_text_file,
            commands::preview_noise_reduction,
            commands::export_noise_reduced_media,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VideoForge AI desktop application");
}
