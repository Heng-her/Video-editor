use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;
use crate::ffmpeg::discovery::BinaryPaths;
use crate::ffmpeg::khmer_ass::SubtitleCuePayload;
use crate::ffmpeg::probe::run_ffprobe;
use crate::ffmpeg::runner::{
    run_ffmpeg_job, JobProgressEvent, JobRegistry, JobTempDir, ProgressStage,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AICapabilities {
    pub python_available: bool,
    pub python_version: Option<String>,
    pub faster_whisper_available: bool,
    pub offline_translation_available: bool,
    #[serde(default)]
    pub deep_filter_net_available: bool,
    pub cuda_available: bool,
    pub model_cache_dir: Option<String>,
    pub cached_models: Vec<String>,
    pub issues: Vec<String>,
}

impl AICapabilities {
    fn unavailable(issue: String, python_available: bool) -> Self {
        Self {
            python_available,
            python_version: None,
            faster_whisper_available: false,
            offline_translation_available: false,
            deep_filter_net_available: false,
            cuda_available: false,
            model_cache_dir: None,
            cached_models: Vec::new(),
            issues: vec![issue],
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleGenerationRequest {
    pub job_id: String,
    pub source_path: String,
    #[serde(default = "default_auto")]
    pub source_language: String,
    #[serde(default = "default_same")]
    pub target_language: String,
    #[serde(default = "default_small")]
    pub whisper_model: String,
    #[serde(default = "default_none")]
    pub translation_provider: String,
    pub gemini_api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleGenerationResult {
    pub detected_language: String,
    pub source_language: String,
    pub target_language: String,
    pub model_used: String,
    pub translation_provider: String,
    pub cues: Vec<SubtitleCuePayload>,
    pub full_text: String,
    pub translated_full_text: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerProgressLine {
    #[serde(rename = "type")]
    event_type: String,
    stage: String,
    percent: f64,
    processed_ms: u64,
    total_ms: u64,
    message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AiServiceEnvironment {
    pub service_dir: PathBuf,
    pub python_bin: PathBuf,
}

fn default_auto() -> String {
    "auto".into()
}
fn default_same() -> String {
    "same".into()
}
fn default_small() -> String {
    "small".into()
}
fn default_none() -> String {
    "none".into()
}

/// Validates discrete enum options passed into the Python AI worker before process launch.
pub fn validate_subtitle_request_options(req: &SubtitleGenerationRequest) -> Result<(), EngineError> {
    if req.job_id.trim().is_empty() {
        return Err(EngineError::Validation("jobId must not be empty.".into()));
    }
    if !matches!(req.source_language.as_str(), "auto" | "km" | "en") {
        return Err(EngineError::Validation(format!(
            "Unsupported sourceLanguage '{}'. Expected 'auto', 'km', or 'en'.",
            req.source_language
        )));
    }
    if !matches!(req.target_language.as_str(), "same" | "km" | "en") {
        return Err(EngineError::Validation(format!(
            "Unsupported targetLanguage '{}'. Expected 'same', 'km', or 'en'.",
            req.target_language
        )));
    }
    if !matches!(
        req.whisper_model.as_str(),
        "tiny" | "base" | "small" | "medium" | "large-v3-turbo" | "large-v3"
    ) {
        return Err(EngineError::Validation(format!(
            "Unsupported whisperModel '{}'.",
            req.whisper_model
        )));
    }
    if !matches!(
        req.translation_provider.as_str(),
        "none" | "offline-nllb" | "gemini"
    ) {
        return Err(EngineError::Validation(format!(
            "Unsupported translationProvider '{}'.",
            req.translation_provider
        )));
    }
    if req.translation_provider == "gemini"
        && req
            .gemini_api_key
            .as_deref()
            .map(|k| k.trim().is_empty())
            .unwrap_or(true)
    {
        return Err(EngineError::Validation(
            "Please provide a Gemini API key when using the Gemini translation option.".into(),
        ));
    }
    Ok(())
}

/// Locates `apps/ai-service` and its isolated `.venv` Python interpreter.
pub fn discover_ai_environment(resource_dir: Option<&Path>) -> Option<AiServiceEnvironment> {
    let mut dir_candidates: Vec<PathBuf> = Vec::new();
    if let Some(explicit) = std::env::var_os("VIDEOFORGE_AI_SERVICE_DIR") {
        dir_candidates.push(PathBuf::from(explicit));
    }
    if let Some(res) = resource_dir {
        dir_candidates.push(res.join("ai-service"));
        dir_candidates.push(res.join("resources/ai-service"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        dir_candidates.push(cwd.join("apps/ai-service"));
        dir_candidates.push(cwd.join("../ai-service"));
        dir_candidates.push(cwd.join("../../apps/ai-service"));
        dir_candidates.push(cwd.join("../../../apps/ai-service"));
    }
    dir_candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ai-service"));

    let service_dir = dir_candidates
        .into_iter()
        .find(|dir| dir.join("videoforge_ai").join("worker.py").is_file())?;
    let service_dir = std::fs::canonicalize(&service_dir).unwrap_or(service_dir);

    let venv_candidates = [
        service_dir.join(".venv").join("Scripts").join("python.exe"),
        service_dir.join(".venv").join("bin").join("python3"),
        service_dir.join(".venv").join("bin").join("python"),
    ];

    let python_bin = std::env::var_os("VIDEOFORGE_PYTHON_BIN")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| venv_candidates.into_iter().find(|p| p.is_file()))
        .unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::from("python")
            } else {
                PathBuf::from("python3")
            }
        });

    Some(AiServiceEnvironment {
        service_dir,
        python_bin,
    })
}

fn configure_python_utf8(cmd: &mut Command) {
    cmd.env("PYTHONUTF8", "1");
    cmd.env("PYTHONIOENCODING", "utf-8");
    configure_hidden_command(cmd);
}

/// Probes the local Python AI environment (`faster-whisper`, NLLB offline translation, DeepFilterNet3, CUDA).
pub async fn probe_ai_capabilities(resource_dir: Option<&Path>) -> AICapabilities {
    let Some(env_paths) = discover_ai_environment(resource_dir) else {
        return AICapabilities::unavailable(
            "VideoForge AI service directory (`apps/ai-service`) was not found.".into(),
            false,
        );
    };

    let mut cmd = Command::new(&env_paths.python_bin);
    cmd.args(["-u", "-m", "videoforge_ai.worker", "--check-status"])
        .current_dir(&env_paths.service_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_python_utf8(&mut cmd);

    let output = match cmd.output().await {
        Ok(out) => out,
        Err(err) => {
            return AICapabilities::unavailable(
                format!(
                    "Failed to launch Python AI worker ('{}'): {err}",
                    env_paths.python_bin.display()
                ),
                false,
            );
        }
    };

    if !output.status.success() {
        let stderr_text = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return AICapabilities::unavailable(
            format!(
                "Python AI worker check failed ({}): {}",
                output.status,
                if stderr_text.is_empty() {
                    "No diagnostic output".into()
                } else {
                    stderr_text
                }
            ),
            false,
        );
    }

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    match serde_json::from_str::<AICapabilities>(stdout_str.trim()) {
        Ok(parsed) => parsed,
        Err(err) => AICapabilities::unavailable(
            format!("Failed to parse Python AI status JSON: {err}"),
            true,
        ),
    }
}

fn map_worker_stage(raw_stage: &str) -> ProgressStage {
    match raw_stage {
        "preparing" => ProgressStage::Preparing,
        "denoising" => ProgressStage::Denoising,
        "transcribing" => ProgressStage::Transcribing,
        "translating" => ProgressStage::Translating,
        "completed" => ProgressStage::Completed,
        "cancelled" => ProgressStage::Cancelled,
        "failed" => ProgressStage::Failed,
        _ => ProgressStage::Transcribing,
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_python_worker_streaming<F>(
    env_paths: &AiServiceEnvironment,
    args: &[String],
    extra_envs: &[(&str, &str)],
    job_id: &str,
    total_ms: u64,
    percent_base: f64,
    percent_span: f64,
    task_label: &str,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<(), EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let mut cancel_rx = registry.register(job_id).await;
    let mut cmd = Command::new(&env_paths.python_bin);
    cmd.args(["-u", "-m", "videoforge_ai.worker"])
        .args(args)
        .current_dir(&env_paths.service_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    configure_python_utf8(&mut cmd);

    for (key, value) in extra_envs {
        cmd.env(key, value);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            registry.unregister(job_id).await;
            return Err(EngineError::AiExecutionFailed(format!(
                "Failed to launch Python AI worker for {task_label}: {err}"
            )));
        }
    };

    let stdout = match child.stdout.take() {
        Some(out) => out,
        None => {
            let _ = child.kill().await;
            registry.unregister(job_id).await;
            return Err(EngineError::AiExecutionFailed(
                "Missing Python AI worker stdout.".into(),
            ));
        }
    };
    let stderr = match child.stderr.take() {
        Some(err_pipe) => err_pipe,
        None => {
            let _ = child.kill().await;
            registry.unregister(job_id).await;
            return Err(EngineError::AiExecutionFailed(
                "Missing Python AI worker stderr.".into(),
            ));
        }
    };

    let stderr_handle = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut collected = String::new();
        let mut line = String::new();
        while let Ok(bytes) = reader.read_line(&mut line).await {
            if bytes == 0 {
                break;
            }
            if collected.len() < 16_384 {
                collected.push_str(&line);
            }
            line.clear();
        }
        collected
    });

    let mut stdout_reader = BufReader::new(stdout).lines();
    let mut cancelled = *cancel_rx.borrow();
    let percent_max = (percent_base + percent_span).min(99.0);

    while !cancelled {
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_ok() && *cancel_rx.borrow() {
                    cancelled = true;
                    break;
                }
            }
            line_res = stdout_reader.next_line() => {
                match line_res {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(progress) = serde_json::from_str::<WorkerProgressLine>(trimmed) {
                            if progress.event_type == "progress" {
                                let mapped_stage = map_worker_stage(&progress.stage);
                                if mapped_stage == ProgressStage::Completed {
                                    continue;
                                }
                                let scaled_percent = (percent_base + (progress.percent / 100.0) * percent_span)
                                    .clamp(percent_base, percent_max);
                                on_progress(JobProgressEvent {
                                    job_id: job_id.to_string(),
                                    stage: mapped_stage,
                                    percent: scaled_percent,
                                    processed_ms: progress.processed_ms.min(total_ms),
                                    total_ms: progress.total_ms.max(total_ms),
                                    eta_seconds: None,
                                    fps: None,
                                    speed: None,
                                    output_bytes: None,
                                    message: progress.message,
                                });
                            }
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }

    if cancelled {
        let _ = child.kill().await;
        let _ = child.wait().await;
        let _ = stderr_handle.await;
        registry.unregister(job_id).await;

        on_progress(JobProgressEvent {
            job_id: job_id.to_string(),
            stage: ProgressStage::Cancelled,
            percent: 0.0,
            processed_ms: 0,
            total_ms,
            eta_seconds: None,
            fps: None,
            speed: None,
            output_bytes: None,
            message: Some(format!("{task_label} cancelled.")),
        });
        return Err(EngineError::JobCancelled(format!(
            "Job '{job_id}' ({task_label}) was cancelled."
        )));
    }

    let status = child.wait().await.map_err(|e| {
        EngineError::AiExecutionFailed(format!("Failed while waiting for Python AI worker: {e}"))
    })?;
    let stderr_tail = stderr_handle.await.unwrap_or_default();
    registry.unregister(job_id).await;

    if !status.success() {
        let trimmed_err = stderr_tail.trim();
        let detail = if trimmed_err.is_empty() {
            format!("Python AI worker exited with status {status}.")
        } else {
            let tail: Vec<&str> = trimmed_err.lines().rev().take(6).collect();
            let ordered: Vec<&str> = tail.into_iter().rev().collect();
            format!("{task_label} failed: {}", ordered.join(" | "))
        };
        on_progress(JobProgressEvent {
            job_id: job_id.to_string(),
            stage: ProgressStage::Failed,
            percent: 0.0,
            processed_ms: 0,
            total_ms,
            eta_seconds: None,
            fps: None,
            speed: None,
            output_bytes: None,
            message: Some(detail.clone()),
        });
        return Err(EngineError::AiExecutionFailed(detail));
    }

    Ok(())
}

/// Runs DeepFilterNet3 AI speech enhancement on a 48kHz 16-bit PCM WAV file into `output_wav`.
#[allow(clippy::too_many_arguments)]
pub async fn run_deepfilternet_wav_denoise<F>(
    resource_dir: Option<&Path>,
    job_id: &str,
    input_wav: &Path,
    output_wav: &Path,
    strength_percent: u8,
    total_ms: u64,
    percent_base: f64,
    percent_span: f64,
    registry: &JobRegistry,
    on_progress: F,
) -> Result<(), EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let env_paths = discover_ai_environment(resource_dir).ok_or_else(|| {
        EngineError::NotFound(
            "AI processing service (`apps/ai-service`) was not found on this installation.".into(),
        )
    })?;

    let args = vec![
        "--denoise".to_string(),
        "--audio".to_string(),
        input_wav.to_string_lossy().into_owned(),
        "--output".to_string(),
        output_wav.to_string_lossy().into_owned(),
        "--strength".to_string(),
        strength_percent.min(100).to_string(),
    ];

    run_python_worker_streaming(
        &env_paths,
        &args,
        &[],
        job_id,
        total_ms,
        percent_base,
        percent_span,
        "DeepFilterNet3 AI noise reduction",
        registry,
        on_progress,
    )
    .await
}

/// Extracts a 16kHz mono PCM WAV copy inside `JobTempDir` without altering source media,
/// then streams Whisper speech-to-text + optional Khmer/English translation from Python.
pub async fn run_subtitle_generation<F>(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    job_id: &str,
    source_path: &Path,
    request: &SubtitleGenerationRequest,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<SubtitleGenerationResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    validate_subtitle_request_options(request)?;

    let env_paths = discover_ai_environment(resource_dir).ok_or_else(|| {
        EngineError::NotFound(
            "AI subtitle engine (`apps/ai-service`) was not found on this installation.".into(),
        )
    })?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Preparing,
        percent: 0.0,
        processed_ms: 0,
        total_ms: 0,
        eta_seconds: None,
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some("Inspecting source media audio track...".into()),
    });

    let probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    if probe.audio.is_none() {
        return Err(EngineError::UnsupportedFormat(
            "Selected video or media file has no audio track for speech-to-text subtitles.".into(),
        ));
    }
    let total_ms = probe.duration_ms.max(1);

    let temp_guard = JobTempDir::create(job_id)?;
    let wav_path = temp_guard.path().join("whisper_input.wav");
    let result_json_path = temp_guard.path().join("subtitle_result.json");

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Preparing,
        percent: 2.0,
        processed_ms: 0,
        total_ms,
        eta_seconds: None,
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some("Extracting temporary 16kHz mono audio for AI analysis...".into()),
    });

    let ffmpeg_args = vec![
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        source_path.to_string_lossy().into_owned(),
        "-vn".to_string(),
        "-map".to_string(),
        "0:a:0".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-ar".to_string(),
        "16000".to_string(),
        "-c:a".to_string(),
        "pcm_s16le".to_string(),
        "-f".to_string(),
        "wav".to_string(),
        "-y".to_string(),
        wav_path.to_string_lossy().into_owned(),
    ];

    run_ffmpeg_job(
        &binaries.ffmpeg,
        job_id,
        ProgressStage::Preparing,
        &ffmpeg_args,
        temp_guard.path(),
        Some(&wav_path),
        total_ms,
        registry,
        |mut ev| {
            if ev.stage == ProgressStage::Preparing {
                ev.percent = (2.0 + ev.percent * 0.08).min(10.0);
                ev.message = Some("Preparing 16kHz mono audio copy...".into());
                on_progress(ev);
            } else {
                on_progress(ev);
            }
        },
    )
    .await?;

    let worker_args = vec![
        "--transcribe".to_string(),
        "--audio".to_string(),
        wav_path.to_string_lossy().into_owned(),
        "--source-lang".to_string(),
        request.source_language.clone(),
        "--target-lang".to_string(),
        request.target_language.clone(),
        "--model".to_string(),
        request.whisper_model.clone(),
        "--translation-provider".to_string(),
        request.translation_provider.clone(),
        "--result-json".to_string(),
        result_json_path.to_string_lossy().into_owned(),
    ];

    let mut extra_envs: Vec<(&str, &str)> = Vec::new();
    let trimmed_gemini = request
        .gemini_api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if request.translation_provider == "gemini" {
        if let Some(key) = trimmed_gemini {
            extra_envs.push(("VIDEOFORGE_GEMINI_API_KEY", key));
        }
    }

    run_python_worker_streaming(
        &env_paths,
        &worker_args,
        &extra_envs,
        job_id,
        total_ms,
        10.0,
        88.0,
        "AI subtitle generation",
        registry,
        |ev| on_progress(ev),
    )
    .await?;

    let raw_result = tokio::fs::read_to_string(&result_json_path)
        .await
        .map_err(|e| {
            EngineError::Storage(format!(
                "AI worker finished without writing result JSON: {e}"
            ))
        })?;
    let parsed_result =
        serde_json::from_str::<SubtitleGenerationResult>(&raw_result).map_err(|e| {
            EngineError::AiExecutionFailed(format!("Failed to parse AI subtitle output JSON: {e}"))
        })?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: total_ms,
        total_ms,
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some(format!(
            "Generated {} subtitle cue(s) ({}).",
            parsed_result.cues.len(),
            parsed_result.detected_language
        )),
    });

    Ok(parsed_result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn probes_python_ai_capabilities_from_workspace_venv() {
        let caps = probe_ai_capabilities(None).await;
        assert!(
            caps.python_available,
            "Expected isolated Python venv for AI service; issues: {:?}",
            caps.issues
        );
        assert!(caps.faster_whisper_available);
        assert!(caps.offline_translation_available);
        assert!(caps.deep_filter_net_available);
    }

    #[test]
    fn validates_subtitle_request_enums_and_gemini_key_requirement() {
        let valid = SubtitleGenerationRequest {
            job_id: "job_sub_1".into(),
            source_path: "video.mp4".into(),
            source_language: "auto".into(),
            target_language: "km".into(),
            whisper_model: "small".into(),
            translation_provider: "offline-nllb".into(),
            gemini_api_key: None,
        };
        assert!(validate_subtitle_request_options(&valid).is_ok());

        let missing_key = SubtitleGenerationRequest {
            translation_provider: "gemini".into(),
            gemini_api_key: Some("   ".into()),
            ..valid.clone()
        };
        assert!(validate_subtitle_request_options(&missing_key).is_err());

        let bad_model = SubtitleGenerationRequest {
            whisper_model: "not-a-model".into(),
            ..valid
        };
        assert!(validate_subtitle_request_options(&bad_model).is_err());
    }
}
