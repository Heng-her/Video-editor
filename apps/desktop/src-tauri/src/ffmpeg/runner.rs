use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{watch, Mutex};

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProgressStage {
    Preparing,
    Probing,
    Proxying,
    Denoising,
    Transcribing,
    Translating,
    Rendering,
    Verifying,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgressEvent {
    pub job_id: String,
    pub stage: ProgressStage,
    pub percent: f64,
    pub processed_ms: u64,
    pub total_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Default)]
pub struct FfmpegProgressState {
    pub processed_ms: u64,
    pub fps: Option<f64>,
    pub speed: Option<f64>,
    pub output_bytes: Option<u64>,
    pub ended: bool,
}

#[derive(Debug)]
struct ActiveJob {
    cancel_tx: watch::Sender<bool>,
}

/// Thread-safe registry tracking active FFmpeg jobs for cancellation.
#[derive(Debug, Default)]
pub struct JobRegistry {
    jobs: Arc<Mutex<HashMap<String, ActiveJob>>>,
}

impl JobRegistry {
    pub async fn register(&self, job_id: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        let mut guard = self.jobs.lock().await;
        guard.insert(job_id.to_string(), ActiveJob { cancel_tx: tx });
        rx
    }

    pub async fn unregister(&self, job_id: &str) {
        let mut guard = self.jobs.lock().await;
        guard.remove(job_id);
    }

    /// Signals cancellation for an active job. Returns `true` if the job was active.
    pub async fn cancel(&self, job_id: &str) -> bool {
        let guard = self.jobs.lock().await;
        if let Some(job) = guard.get(job_id) {
            let _ = job.cancel_tx.send(true);
            return true;
        }
        false
    }
}

/// RAII guard ensuring per-job temporary working directories are always cleaned up.
pub struct JobTempDir {
    path: PathBuf,
}

impl JobTempDir {
    pub fn create(job_id: &str) -> Result<Self, EngineError> {
        let dir = std::env::temp_dir()
            .join("videoforge-jobs")
            .join(format!("{}_{}", job_id, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).map_err(|e| {
            EngineError::Storage(format!("Failed to create job temp directory: {e}"))
        })?;
        Ok(Self { path: dir })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for JobTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// Parses a single `key=value` line emitted by `ffmpeg -progress pipe:1`.
/// Returns `true` when `progress=continue` or `progress=end` marks a complete report block.
pub fn apply_progress_line(line: &str, state: &mut FfmpegProgressState) -> bool {
    let trimmed = line.trim();
    let Some((key, value)) = trimmed.split_once('=') else {
        return false;
    };

    match key {
        "out_time_us" => {
            if let Ok(us) = value.parse::<i64>() {
                if us >= 0 {
                    state.processed_ms = (us as u64) / 1000;
                }
            }
        }
        "out_time_ms" => {
            // Legacy FFmpeg prints microseconds under `out_time_ms` when `out_time_us` is absent.
            if state.processed_ms == 0 {
                if let Ok(us) = value.parse::<i64>() {
                    if us >= 0 {
                        state.processed_ms = (us as u64) / 1000;
                    }
                }
            }
        }
        "fps" => {
            if let Ok(fps) = value.parse::<f64>() {
                if fps.is_finite() && fps >= 0.0 {
                    state.fps = Some(fps);
                }
            }
        }
        "speed" => {
            let numeric = value.trim().trim_end_matches('x');
            if let Ok(speed) = numeric.parse::<f64>() {
                if speed.is_finite() && speed > 0.0 {
                    state.speed = Some(speed);
                }
            }
        }
        "total_size" => {
            if let Ok(bytes) = value.parse::<u64>() {
                state.output_bytes = Some(bytes);
            }
        }
        "progress" => {
            state.ended = value == "end";
            return true;
        }
        _ => {}
    }

    false
}

/// Builds a `JobProgressEvent` with clamped `[0, 100]` progress and ETA estimate.
pub fn build_progress_event(
    job_id: &str,
    stage: ProgressStage,
    state: &FfmpegProgressState,
    total_ms: u64,
) -> JobProgressEvent {
    let percent = if state.ended {
        100.0
    } else if total_ms > 0 {
        ((state.processed_ms as f64 / total_ms as f64) * 100.0).clamp(0.0, 99.9)
    } else {
        0.0
    };

    let eta_seconds = match (state.speed, total_ms.checked_sub(state.processed_ms)) {
        (Some(speed), Some(remaining_ms)) if speed > 0.0 && remaining_ms > 0 && !state.ended => {
            Some((remaining_ms as f64 / 1000.0) / speed)
        }
        _ => None,
    };

    JobProgressEvent {
        job_id: job_id.to_string(),
        stage,
        percent,
        processed_ms: state.processed_ms,
        total_ms,
        eta_seconds,
        fps: state.fps,
        speed: state.speed,
        output_bytes: state.output_bytes,
        message: None,
    }
}

/// Executes FFmpeg asynchronously with controlled argument vectors, live progress callbacks,
/// and deterministic cancellation + temp/partial-output cleanup.
pub async fn run_ffmpeg_job<F>(
    ffmpeg_bin: &Path,
    job_id: &str,
    stage: ProgressStage,
    args: &[String],
    working_dir: &Path,
    output_file_to_cleanup_on_cancel: Option<&Path>,
    total_ms: u64,
    registry: &JobRegistry,
    on_progress: F,
) -> Result<(), EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let cancel_rx = registry.register(job_id).await;
    let outcome = run_ffmpeg_inner(
        ffmpeg_bin,
        job_id,
        stage,
        args,
        working_dir,
        output_file_to_cleanup_on_cancel,
        total_ms,
        cancel_rx,
        on_progress,
    )
    .await;
    registry.unregister(job_id).await;
    outcome
}

#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_inner<F>(
    ffmpeg_bin: &Path,
    job_id: &str,
    stage: ProgressStage,
    args: &[String],
    working_dir: &Path,
    output_file_to_cleanup_on_cancel: Option<&Path>,
    total_ms: u64,
    mut cancel_rx: watch::Receiver<bool>,
    mut on_progress: F,
) -> Result<(), EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.args(["-hide_banner", "-nostats", "-progress", "pipe:1"])
        .args(args)
        .current_dir(working_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    configure_hidden_command(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        EngineError::FfmpegExecutionFailed(format!("Failed to start FFmpeg process: {e}"))
    })?;

    let mut stdin = child.stdin.take();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| EngineError::FfmpegExecutionFailed("Missing FFmpeg stdout pipe.".into()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| EngineError::FfmpegExecutionFailed("Missing FFmpeg stderr pipe.".into()))?;

    let stderr_handle = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut collected = String::new();
        let mut line = String::new();
        while let Ok(bytes) = reader.read_line(&mut line).await {
            if bytes == 0 {
                break;
            }
            if collected.len() < 8192 {
                collected.push_str(&line);
            }
            line.clear();
        }
        collected
    });

    let mut stdout_reader = BufReader::new(stdout).lines();
    let mut progress_state = FfmpegProgressState::default();
    let mut cancelled = *cancel_rx.borrow();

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
                        if apply_progress_line(&line, &mut progress_state) {
                            on_progress(build_progress_event(job_id, stage, &progress_state, total_ms));
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }

    if cancelled {
        if let Some(mut child_stdin) = stdin.take() {
            let _ = child_stdin.write_all(b"q\n").await;
            let _ = child_stdin.flush().await;
        }

        let wait_grace = tokio::time::timeout(Duration::from_millis(800), child.wait()).await;
        if wait_grace.is_err() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }

        if let Some(partial_out) = output_file_to_cleanup_on_cancel {
            let _ = tokio::fs::remove_file(partial_out).await;
        }
        let _ = stderr_handle.await;

        on_progress(JobProgressEvent {
            job_id: job_id.to_string(),
            stage: ProgressStage::Cancelled,
            percent: 0.0,
            processed_ms: progress_state.processed_ms,
            total_ms,
            eta_seconds: None,
            fps: None,
            speed: None,
            output_bytes: None,
            message: Some("Cancelled by user.".into()),
        });

        return Err(EngineError::JobCancelled(format!("Job '{job_id}' was cancelled.")));
    }

    drop(stdin);
    let status = child.wait().await.map_err(|e| {
        EngineError::FfmpegExecutionFailed(format!("Failed waiting for FFmpeg exit: {e}"))
    })?;
    let stderr_text = stderr_handle.await.unwrap_or_default();

    if !status.success() {
        return Err(EngineError::FfmpegExecutionFailed(if stderr_text.trim().is_empty() {
            format!("FFmpeg failed with exit status {status}")
        } else {
            stderr_text.trim().to_string()
        }));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::discovery::discover_binaries;

    #[test]
    fn parses_ffmpeg_progress_blocks_and_computes_eta() {
        let mut state = FfmpegProgressState::default();
        assert!(!apply_progress_line("out_time_us=5000000", &mut state));
        assert!(!apply_progress_line("fps=60.0", &mut state));
        assert!(!apply_progress_line("speed=2.0x", &mut state));
        assert!(!apply_progress_line("total_size=524288", &mut state));
        assert!(apply_progress_line("progress=continue", &mut state));

        let ev = build_progress_event("job_1", ProgressStage::Rendering, &state, 10_000);
        assert_eq!(ev.processed_ms, 5000);
        assert!((ev.percent - 50.0).abs() < 0.01);
        assert_eq!(ev.eta_seconds, Some(2.5));
        assert_eq!(ev.output_bytes, Some(524_288));

        assert!(apply_progress_line("progress=end", &mut state));
        let done = build_progress_event("job_1", ProgressStage::Rendering, &state, 10_000);
        assert_eq!(done.percent, 100.0);
        assert_eq!(done.eta_seconds, None);
    }

    #[tokio::test]
    async fn cancels_real_ffmpeg_job_and_cleans_temp_and_partial_output() {
        use tokio::sync::Notify;

        let binaries = discover_binaries(None).expect("ffmpeg on PATH");
        let registry = Arc::new(JobRegistry::default());
        let job_id = "test_cancel_job";
        let temp_guard = JobTempDir::create(job_id).expect("create temp dir");
        let temp_path_copy = temp_guard.path().to_path_buf();
        let partial_out = temp_guard.path().join("partial.mp4");

        // `-re` paces input at 1x real time so cancellation runs deterministically mid-job.
        let args = vec![
            "-loglevel".to_string(),
            "error".to_string(),
            "-re".to_string(),
            "-f".to_string(),
            "lavfi".to_string(),
            "-i".to_string(),
            "color=c=black:s=320x180:d=15".to_string(),
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "ultrafast".to_string(),
            "-y".to_string(),
            partial_out.to_string_lossy().to_string(),
        ];

        let first_progress = Arc::new(Notify::new());
        let first_progress_waiter = Arc::clone(&first_progress);
        let reg_clone = Arc::clone(&registry);
        let cancel_trigger = tokio::spawn(async move {
            first_progress_waiter.notified().await;
            assert!(reg_clone.cancel(job_id).await);
        });

        let mut events = Vec::new();
        let mut notified = false;
        let res = run_ffmpeg_job(
            &binaries.ffmpeg,
            job_id,
            ProgressStage::Rendering,
            &args,
            temp_guard.path(),
            Some(&partial_out),
            15_000,
            &registry,
            |ev| {
                events.push(ev);
                if !notified {
                    notified = true;
                    first_progress.notify_one();
                }
            },
        )
        .await;

        cancel_trigger.await.expect("cancel task finished");
        assert!(matches!(res, Err(EngineError::JobCancelled(_))));
        assert!(!partial_out.exists(), "partial output must be removed on cancel");
        assert!(
            events.iter().any(|e| e.stage == ProgressStage::Rendering),
            "at least one rendering progress event should fire before cancel"
        );
        assert!(
            events.last().map(|e| e.stage) == Some(ProgressStage::Cancelled),
            "last event must report Cancelled"
        );

        drop(temp_guard);
        assert!(!temp_path_copy.exists(), "per-job temp directory must be removed");
    }
}

