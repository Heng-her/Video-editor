use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

use crate::ai::{
    probe_ai_capabilities, run_subtitle_generation, AICapabilities, SubtitleGenerationRequest,
    SubtitleGenerationResult,
};
use crate::error::{AppErrorPayload, EngineError};
use crate::ffmpeg::audio_ops::{
    run_denoise_audio_preview, run_export_denoised_media, AudioDenoiseExportRequest,
    AudioDenoisePreviewRequest, AudioDenoisePreviewResult,
};
use crate::ffmpeg::discovery::{
    discover_binaries, probe_capabilities, CapabilitiesState, FFmpegCapabilities,
};
use crate::ffmpeg::export_ops::{
    collect_protected_input_paths, resolve_export_source, run_desktop_export,
    verify_exported_file, ExportJobRequestPayload, ExportVerificationResult,
};
use crate::ffmpeg::khmer_ass::{
    export_khmer_prototype_clip as run_export_khmer_prototype_clip,
    render_khmer_prototype_frame as run_render_khmer_prototype_frame,
    KhmerPrototypeRequest, KhmerPrototypeResult,
};
use crate::ffmpeg::media_ops::{
    generate_proxy as run_generate_proxy, generate_thumbnail as run_generate_thumbnail,
    ProxyResult, ThumbnailResult,
};
use crate::ffmpeg::probe::{run_ffprobe, MediaProbeResult};
use crate::ffmpeg::runner::{JobProgressEvent, JobRegistry};
use crate::security::paths::{has_unsafe_path_segments, validate_output_path, AllowedPathsState};
use crate::storage::{
    clear_recovery_in_dir, delete_project_in_dir, list_projects_in_dir, load_project_in_dir,
    load_recovery_in_dir, resolve_projects_root, save_autosave_in_dir, save_project_in_dir,
    ProjectSummaryPayload,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheDirs {
    pub root_dir: String,
    pub thumbnails_dir: String,
    pub proxies_dir: String,
    pub audio_clean_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatsPayload {
    pub size_bytes: u64,
    pub modified_time_ms: u64,
}

pub fn resolve_default_cache_root(app: &tauri::AppHandle) -> Result<PathBuf, EngineError> {
    let base_cache = app.path().app_cache_dir().map_err(|e| {
        EngineError::Storage(format!("Could not resolve application cache directory: {e}"))
    })?;
    Ok(base_cache.join("videoforge-cache"))
}

#[tauri::command]
pub async fn check_ffmpeg_capabilities(
    app: tauri::AppHandle,
    cache: tauri::State<'_, CapabilitiesState>,
) -> Result<FFmpegCapabilities, AppErrorPayload> {
    if let Some(existing) = cache.get_cached() {
        return Ok(existing);
    }

    let resource_dir = app.path().resource_dir().ok();
    let caps = probe_capabilities(resource_dir.as_deref()).await;
    cache.set_cached(caps.clone());
    Ok(caps)
}

#[tauri::command]
pub fn get_media_cache_dirs(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
) -> Result<MediaCacheDirs, AppErrorPayload> {
    let cache_root = resolve_default_cache_root(&app).map_err(AppErrorPayload::from)?;
    let registered_root = allowed
        .register_cache_root(&cache_root)
        .map_err(AppErrorPayload::from)?;

    let thumbnails_dir = registered_root.join("thumbnails");
    let proxies_dir = registered_root.join("proxies");
    let audio_clean_dir = registered_root.join("audio-clean");
    std::fs::create_dir_all(&thumbnails_dir).map_err(|e| {
        AppErrorPayload::from(EngineError::Storage(format!(
            "Failed to create thumbnails cache folder: {e}"
        )))
    })?;
    std::fs::create_dir_all(&proxies_dir).map_err(|e| {
        AppErrorPayload::from(EngineError::Storage(format!(
            "Failed to create proxies cache folder: {e}"
        )))
    })?;
    std::fs::create_dir_all(&audio_clean_dir).map_err(|e| {
        AppErrorPayload::from(EngineError::Storage(format!(
            "Failed to create audio-clean cache folder: {e}"
        )))
    })?;

    app.asset_protocol_scope()
        .allow_directory(&registered_root, true)
        .map_err(|e| {
            AppErrorPayload::from(EngineError::PermissionDenied(format!(
                "Failed to register cache directory asset scope: {e}"
            )))
        })?;

    Ok(MediaCacheDirs {
        root_dir: registered_root.to_string_lossy().into_owned(),
        thumbnails_dir: thumbnails_dir.to_string_lossy().into_owned(),
        proxies_dir: proxies_dir.to_string_lossy().into_owned(),
        audio_clean_dir: audio_clean_dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn authorize_media_paths(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    paths: Vec<String>,
) -> Result<Vec<String>, AppErrorPayload> {
    let scope = app.asset_protocol_scope();
    let mut authorized = Vec::with_capacity(paths.len());

    for raw in paths {
        let verified = allowed.authorize_file(&raw).map_err(AppErrorPayload::from)?;
        scope.allow_file(&verified).map_err(|e| {
            AppErrorPayload::from(EngineError::PermissionDenied(format!(
                "Failed to register asset scope for '{}': {e}",
                verified.display()
            )))
        })?;
        authorized.push(verified.to_string_lossy().into_owned());
    }

    Ok(authorized)
}

#[tauri::command]
pub fn file_exists(path: String) -> Result<bool, AppErrorPayload> {
    if has_unsafe_path_segments(&path) {
        return Err(AppErrorPayload::from(EngineError::PathSecurity(
            "Path is empty, contains null bytes, or attempts traversal.".into(),
        )));
    }
    Ok(std::path::Path::new(path.trim()).is_file())
}

#[tauri::command]
pub async fn get_file_stats(
    allowed: tauri::State<'_, AllowedPathsState>,
    path: String,
) -> Result<FileStatsPayload, AppErrorPayload> {
    let verified = allowed
        .ensure_authorized_file(&path)
        .map_err(AppErrorPayload::from)?;
    let meta = tokio::fs::metadata(&verified).await.map_err(|e| {
        AppErrorPayload::from(EngineError::NotFound(format!(
            "Cannot inspect '{}': {e}",
            verified.display()
        )))
    })?;

    let modified_time_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(FileStatsPayload {
        size_bytes: meta.len(),
        modified_time_ms,
    })
}

#[tauri::command]
pub async fn probe_media_file(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    source_path: String,
) -> Result<MediaProbeResult, AppErrorPayload> {
    let verified = allowed
        .ensure_authorized_file(&source_path)
        .map_err(AppErrorPayload::from)?;
    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_ffprobe(&binaries.ffprobe, &verified)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn generate_thumbnail(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    source_path: String,
    output_path: String,
    timestamp_ms: u64,
    max_width: u32,
) -> Result<ThumbnailResult, AppErrorPayload> {
    let verified_src = allowed
        .ensure_authorized_file(&source_path)
        .map_err(AppErrorPayload::from)?;
    let verified_out = allowed
        .validate_cache_output_path(&output_path, &[verified_src.as_path()])
        .map_err(AppErrorPayload::from)?;

    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_generate_thumbnail(&binaries, &verified_src, &verified_out, timestamp_ms, max_width)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn generate_proxy(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    job_id: String,
    source_path: String,
    output_path: String,
    max_height: u32,
    on_event: Channel<JobProgressEvent>,
) -> Result<ProxyResult, AppErrorPayload> {
    let trimmed_job_id = job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let verified_src = allowed
        .ensure_authorized_file(&source_path)
        .map_err(AppErrorPayload::from)?;
    let verified_out = allowed
        .validate_cache_output_path(&output_path, &[verified_src.as_path()])
        .map_err(AppErrorPayload::from)?;

    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_generate_proxy(
        &binaries,
        trimmed_job_id,
        &verified_src,
        &verified_out,
        max_height,
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn cancel_media_task(
    registry: tauri::State<'_, JobRegistry>,
    job_id: String,
) -> Result<(), AppErrorPayload> {
    let trimmed = job_id.trim();
    if trimmed.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }
    registry.cancel(trimmed).await;
    Ok(())
}

#[tauri::command]
pub async fn list_projects(
    app: tauri::AppHandle,
) -> Result<Vec<ProjectSummaryPayload>, AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    list_projects_in_dir(&root)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn load_project_json(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<serde_json::Value, AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    load_project_in_dir(&root, &project_id)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn save_project_json(
    app: tauri::AppHandle,
    project_id: String,
    document: serde_json::Value,
) -> Result<(), AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    save_project_in_dir(&root, &project_id, &document)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn save_autosave_json(
    app: tauri::AppHandle,
    project_id: String,
    document: serde_json::Value,
) -> Result<(), AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    save_autosave_in_dir(&root, &project_id, &document)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn load_recovery_json(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Option<serde_json::Value>, AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    load_recovery_in_dir(&root, &project_id)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn clear_recovery(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<(), AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    clear_recovery_in_dir(&root, &project_id)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn delete_project(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<(), AppErrorPayload> {
    let root = resolve_projects_root(&app).map_err(AppErrorPayload::from)?;
    delete_project_in_dir(&root, &project_id)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn render_khmer_prototype_frame(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    request: KhmerPrototypeRequest,
) -> Result<KhmerPrototypeResult, AppErrorPayload> {
    let verified_out = allowed
        .validate_cache_output_path(&request.output_path, &[])
        .map_err(AppErrorPayload::from)?;
    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_render_khmer_prototype_frame(&binaries, resource_dir.as_deref(), &request, &verified_out)
        .await
        .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn export_khmer_prototype_clip(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    job_id: String,
    request: KhmerPrototypeRequest,
    on_event: Channel<JobProgressEvent>,
) -> Result<KhmerPrototypeResult, AppErrorPayload> {
    let trimmed_job_id = job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let verified_out = allowed
        .validate_cache_output_path(&request.output_path, &[])
        .map_err(AppErrorPayload::from)?;
    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_export_khmer_prototype_clip(
        &binaries,
        resource_dir.as_deref(),
        trimmed_job_id,
        &request,
        &verified_out,
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn start_export(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    cache: tauri::State<'_, CapabilitiesState>,
    request: ExportJobRequestPayload,
    on_event: Channel<JobProgressEvent>,
) -> Result<ExportVerificationResult, AppErrorPayload> {
    let trimmed_job_id = request.job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let settings = request
        .settings
        .clone()
        .unwrap_or_else(|| request.project.export_settings.clone());

    let source_plan = resolve_export_source(&request.project, settings.format)
        .map_err(AppErrorPayload::from)?;
    let verified_src = allowed
        .ensure_authorized_file(&source_plan.raw_original_path)
        .map_err(AppErrorPayload::from)?;

    let mut protected_paths = collect_protected_input_paths(&request.project);
    protected_paths.push(verified_src.clone());
    let protected_refs: Vec<&std::path::Path> =
        protected_paths.iter().map(|p| p.as_path()).collect();
    let verified_out = validate_output_path(&request.output_path, &protected_refs)
        .map_err(AppErrorPayload::from)?;

    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;
    let caps = match cache.get_cached() {
        Some(existing) => existing,
        None => {
            let probed = probe_capabilities(resource_dir.as_deref()).await;
            cache.set_cached(probed.clone());
            probed
        }
    };

    let result = run_desktop_export(
        &binaries,
        &caps,
        resource_dir.as_deref(),
        trimmed_job_id,
        &verified_src,
        &verified_out,
        &source_plan,
        &settings,
        request.subtitle_cues.as_deref(),
        request.subtitle_display_mode.unwrap_or_default(),
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)?;

    if let Ok(authorized_out) = allowed.authorize_file(&result.output_path) {
        let _ = app.asset_protocol_scope().allow_file(&authorized_out);
    }

    Ok(result)
}

#[tauri::command]
pub async fn verify_export_output(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    output_path: String,
    expected_duration_ms: Option<u64>,
) -> Result<ExportVerificationResult, AppErrorPayload> {
    let verified_out = allowed
        .ensure_authorized_file(&output_path)
        .map_err(AppErrorPayload::from)?;
    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    verify_exported_file(
        &binaries,
        &verified_out,
        None,
        None,
        false,
        expected_duration_ms,
    )
    .await
    .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn check_ai_capabilities(app: tauri::AppHandle) -> Result<AICapabilities, AppErrorPayload> {
    let resource_dir = app.path().resource_dir().ok();
    Ok(probe_ai_capabilities(resource_dir.as_deref()).await)
}

#[tauri::command]
pub async fn generate_subtitles(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    request: SubtitleGenerationRequest,
    on_event: Channel<JobProgressEvent>,
) -> Result<SubtitleGenerationResult, AppErrorPayload> {
    let trimmed_job_id = request.job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let verified_src = allowed
        .ensure_authorized_file(&request.source_path)
        .map_err(AppErrorPayload::from)?;
    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    run_subtitle_generation(
        &binaries,
        resource_dir.as_deref(),
        trimmed_job_id,
        &verified_src,
        &request,
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)
}

#[tauri::command]
pub async fn save_subtitle_text_file(
    output_path: String,
    content: String,
) -> Result<String, AppErrorPayload> {
    let verified_out = validate_output_path(&output_path, &[]).map_err(AppErrorPayload::from)?;
    let tmp_path = verified_out.with_extension(format!("subtmp.{}", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp_path, content.as_bytes())
        .await
        .map_err(|e| {
            AppErrorPayload::from(EngineError::Storage(format!(
                "Failed to write subtitle file: {e}"
            )))
        })?;

    if let Err(err) = tokio::fs::rename(&tmp_path, &verified_out).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(AppErrorPayload::from(EngineError::Storage(format!(
            "Failed to finalize subtitle file: {err}"
        ))));
    }

    Ok(verified_out.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn preview_noise_reduction(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    request: AudioDenoisePreviewRequest,
    on_event: Channel<JobProgressEvent>,
) -> Result<AudioDenoisePreviewResult, AppErrorPayload> {
    let trimmed_job_id = request.job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let verified_src = allowed
        .ensure_authorized_file(&request.source_path)
        .map_err(AppErrorPayload::from)?;
    let verified_out = allowed
        .validate_cache_output_path(&request.output_path, &[verified_src.as_path()])
        .map_err(AppErrorPayload::from)?;

    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    let result = run_denoise_audio_preview(
        &binaries,
        resource_dir.as_deref(),
        trimmed_job_id,
        &verified_src,
        &verified_out,
        &request.options,
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)?;

    let _ = app.asset_protocol_scope().allow_file(&verified_out);
    Ok(result)
}

#[tauri::command]
pub async fn export_noise_reduced_media(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPathsState>,
    registry: tauri::State<'_, JobRegistry>,
    request: AudioDenoiseExportRequest,
    on_event: Channel<JobProgressEvent>,
) -> Result<ExportVerificationResult, AppErrorPayload> {
    let trimmed_job_id = request.job_id.trim();
    if trimmed_job_id.is_empty() {
        return Err(AppErrorPayload::from(EngineError::Validation(
            "jobId must not be empty.".into(),
        )));
    }

    let verified_src = allowed
        .ensure_authorized_file(&request.source_path)
        .map_err(AppErrorPayload::from)?;
    let verified_out =
        validate_output_path(&request.output_path, &[verified_src.as_path()])
            .map_err(AppErrorPayload::from)?;

    let resource_dir = app.path().resource_dir().ok();
    let binaries = discover_binaries(resource_dir.as_deref()).map_err(AppErrorPayload::from)?;

    let verification = run_export_denoised_media(
        &binaries,
        resource_dir.as_deref(),
        trimmed_job_id,
        &verified_src,
        &verified_out,
        &request.options,
        &registry,
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
    .map_err(AppErrorPayload::from)?;

    if let Ok(authorized_out) = allowed.authorize_file(&verification.output_path) {
        let _ = app.asset_protocol_scope().allow_file(&authorized_out);
    }

    Ok(verification)
}
