use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::Serialize;
use tokio::process::Command;

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;
use crate::ffmpeg::discovery::BinaryPaths;
use crate::ffmpeg::probe::run_ffprobe;
use crate::ffmpeg::runner::{run_ffmpeg_job, JobProgressEvent, JobRegistry, JobTempDir, ProgressStage};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub codec: String,
}

fn to_even_dimension(value: f64) -> u32 {
    let rounded = value.round().max(2.0) as u32;
    if rounded % 2 == 0 {
        rounded
    } else {
        rounded + 1
    }
}

/// Computes aspect-preserving even thumbnail dimensions without upscaling smaller sources.
pub fn compute_thumbnail_dimensions(source_width: u32, source_height: u32, max_width: u32) -> (u32, u32) {
    let clamped_max = max_width.max(16);
    if source_width <= clamped_max {
        return (
            to_even_dimension(f64::from(source_width)),
            to_even_dimension(f64::from(source_height)),
        );
    }
    let scale = f64::from(clamped_max) / f64::from(source_width);
    (
        to_even_dimension(f64::from(clamped_max)),
        to_even_dimension(f64::from(source_height) * scale),
    )
}

/// Computes aspect-preserving even proxy dimensions scaled by the shorter edge, never upscaling.
pub fn compute_proxy_dimensions(
    source_width: u32,
    source_height: u32,
    max_short_side: u32,
) -> (u32, u32) {
    let clamped_max = max_short_side.max(144);
    let short_side = source_width.min(source_height);
    if short_side <= clamped_max {
        return (
            to_even_dimension(f64::from(source_width)),
            to_even_dimension(f64::from(source_height)),
        );
    }

    let scale = f64::from(clamped_max) / f64::from(short_side);
    (
        to_even_dimension(f64::from(source_width) * scale),
        to_even_dimension(f64::from(source_height) * scale),
    )
}

/// Generates a single JPEG thumbnail in the managed cache directory without modifying source media.
pub async fn generate_thumbnail(
    binaries: &BinaryPaths,
    source_path: &Path,
    output_path: &Path,
    timestamp_ms: u64,
    max_width: u32,
) -> Result<ThumbnailResult, EngineError> {
    let probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    let video = probe.video.ok_or_else(|| {
        EngineError::UnsupportedFormat("Cannot extract a video thumbnail from an audio-only file.".into())
    })?;

    let (width, height) = compute_thumbnail_dimensions(video.width, video.height, max_width);
    let clamped_seek_ms = if probe.duration_ms > 50 {
        timestamp_ms.min(probe.duration_ms - 50)
    } else {
        0
    };

    let primary_ok = invoke_thumbnail_ffmpeg(
        &binaries.ffmpeg,
        source_path,
        output_path,
        clamped_seek_ms,
        width,
        height,
    )
    .await;

    if (primary_ok.is_err() || !is_non_empty_file(output_path).await) && clamped_seek_ms > 0 {
        invoke_thumbnail_ffmpeg(&binaries.ffmpeg, source_path, output_path, 0, width, height)
            .await?;
    } else {
        primary_ok?;
    }

    if !is_non_empty_file(output_path).await {
        return Err(EngineError::FfmpegExecutionFailed(
            "Thumbnail extraction completed without producing an output file.".into(),
        ));
    }

    Ok(ThumbnailResult {
        output_path: output_path.to_string_lossy().into_owned(),
        width,
        height,
    })
}

async fn invoke_thumbnail_ffmpeg(
    ffmpeg_bin: &Path,
    source_path: &Path,
    output_path: &Path,
    seek_ms: u64,
    width: u32,
    height: u32,
) -> Result<(), EngineError> {
    let seek_seconds = format!("{:.3}", (seek_ms as f64) / 1000.0);
    let scale_filter = format!("scale={width}:{height}:flags=lanczos");

    let mut cmd = Command::new(ffmpeg_bin);
    cmd.args(["-hide_banner", "-loglevel", "error", "-ss", &seek_seconds, "-i"])
        .arg(source_path)
        .args(["-frames:v", "1", "-vf", &scale_filter, "-q:v", "4", "-y"])
        .arg(output_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    configure_hidden_command(&mut cmd);

    let output = cmd.output().await.map_err(|e| {
        EngineError::FfmpegExecutionFailed(format!("Failed to spawn thumbnail FFmpeg process: {e}"))
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(EngineError::FfmpegExecutionFailed(if stderr.is_empty() {
            format!("Thumbnail FFmpeg exited with status {}", output.status)
        } else {
            stderr
        }));
    }

    Ok(())
}

/// Generates a lightweight, seek-friendly H.264/AAC MP4 preview proxy atomically inside cache.
pub async fn generate_proxy<F>(
    binaries: &BinaryPaths,
    job_id: &str,
    source_path: &Path,
    output_path: &Path,
    max_height: u32,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<ProxyResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    let video = probe.video.ok_or_else(|| {
        EngineError::UnsupportedFormat("Cannot generate a video proxy from an audio-only file.".into())
    })?;

    let (proxy_w, proxy_h) = compute_proxy_dimensions(video.width, video.height, max_height);
    let temp_guard = JobTempDir::create(job_id)?;
    let part_path = make_staging_proxy_path(output_path, job_id);

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Preparing,
        percent: 0.0,
        processed_ms: 0,
        total_ms: probe.duration_ms,
        eta_seconds: None,
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some("Preparing preview proxy transcode...".into()),
    });

    let scale_filter = format!("scale={proxy_w}:{proxy_h}:flags=bilinear");
    let args = vec![
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        source_path.to_string_lossy().into_owned(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "0:a:0?".to_string(),
        "-vf".to_string(),
        scale_filter,
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-crf".to_string(),
        "23".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-g".to_string(),
        "15".to_string(),
        "-keyint_min".to_string(),
        "15".to_string(),
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "128k".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-f".to_string(),
        "mp4".to_string(),
        "-y".to_string(),
        part_path.to_string_lossy().into_owned(),
    ];

    let run_res = run_ffmpeg_job(
        &binaries.ffmpeg,
        job_id,
        ProgressStage::Proxying,
        &args,
        temp_guard.path(),
        Some(&part_path),
        probe.duration_ms,
        registry,
        |ev| on_progress(ev),
    )
    .await;

    if let Err(err) = run_res {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(err);
    }

    if !is_non_empty_file(&part_path).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(EngineError::ExportVerificationFailed(
            "Proxy transcode completed without producing output data.".into(),
        ));
    }

    if let Err(err) = tokio::fs::rename(&part_path, output_path).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(EngineError::Storage(format!(
            "Failed to finalize proxy file '{}': {err}",
            output_path.display()
        )));
    }

    let verified_probe = run_ffprobe(&binaries.ffprobe, output_path).await?;
    let verified_video = verified_probe.video.ok_or_else(|| {
        EngineError::ExportVerificationFailed("Generated proxy lacks a valid video stream.".into())
    })?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: probe.duration_ms,
        total_ms: probe.duration_ms,
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: Some(verified_probe.file_size_bytes),
        message: Some("Preview proxy ready.".into()),
    });

    Ok(ProxyResult {
        output_path: output_path.to_string_lossy().into_owned(),
        width: verified_video.width,
        height: verified_video.height,
        codec: verified_video.codec,
    })
}

fn make_staging_proxy_path(output_path: &Path, job_id: &str) -> PathBuf {
    let parent = output_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = output_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("proxy");
    parent.join(format!("{stem}.{job_id}.part.mp4"))
}

async fn is_non_empty_file(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::discovery::discover_binaries;
    use std::sync::Arc;

    #[test]
    fn computes_aspect_preserving_even_dimensions_without_upscaling() {
        assert_eq!(compute_thumbnail_dimensions(1920, 1080, 320), (320, 180));
        assert_eq!(compute_thumbnail_dimensions(160, 90, 320), (160, 90));
        assert_eq!(compute_proxy_dimensions(1920, 1080, 720), (1280, 720));
        assert_eq!(compute_proxy_dimensions(1080, 1920, 720), (720, 1280));
        assert_eq!(compute_proxy_dimensions(640, 360, 720), (640, 360));
    }

    #[tokio::test]
    async fn generates_real_thumbnail_and_proxy_from_synthetic_source_without_mutating_source() {
        let binaries = discover_binaries(None).expect("ffmpeg on PATH");
        let work_dir =
            std::env::temp_dir().join(format!("vf_media_ops_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work_dir).expect("create test work dir");

        let source_clip = work_dir.join("source_1920x1080.mp4");
        let mut cmd = Command::new(&binaries.ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=1280x720:d=1.2",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            "1.2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-y",
        ])
        .arg(&source_clip);
        configure_hidden_command(&mut cmd);
        let status = cmd.status().await.expect("create synthetic source clip");
        assert!(status.success());

        let original_bytes = std::fs::read(&source_clip).expect("read original source bytes");

        // 1. Thumbnail test
        let thumb_out = work_dir.join("thumb.jpg");
        let thumb = generate_thumbnail(&binaries, &source_clip, &thumb_out, 500, 320)
            .await
            .expect("thumbnail succeeds");
        assert_eq!(thumb.width, 320);
        assert_eq!(thumb.height, 180);
        assert!(thumb_out.is_file() && std::fs::metadata(&thumb_out).unwrap().len() > 0);

        // 2. Proxy test
        let proxy_out = work_dir.join("proxy.mp4");
        let registry = Arc::new(JobRegistry::default());
        let mut events = Vec::new();
        let proxy = generate_proxy(
            &binaries,
            "proxy_test_1",
            &source_clip,
            &proxy_out,
            480,
            &registry,
            |ev| events.push(ev),
        )
        .await
        .expect("proxy succeeds");
        assert_eq!(proxy.width, 854);
        assert_eq!(proxy.height, 480);
        assert_eq!(proxy.codec, "h264");
        assert!(proxy_out.is_file());
        assert_eq!(
            events.last().map(|e| e.stage),
            Some(ProgressStage::Completed)
        );

        // Source file must remain completely untouched
        let after_bytes = std::fs::read(&source_clip).expect("re-read original source bytes");
        assert_eq!(original_bytes, after_bytes);

        std::fs::remove_dir_all(&work_dir).ok();
    }
}

