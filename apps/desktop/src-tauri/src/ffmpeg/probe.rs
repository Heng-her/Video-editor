use std::path::Path;
use std::process::Stdio;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PreviewCompatibility {
    Native,
    ProxyRecommended,
    ProxyRequired,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaVideoMetadata {
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub frame_rate_num: u32,
    pub frame_rate_den: u32,
    pub fps: f64,
    pub is_vfr: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pixel_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_space: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_rate: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAudioMetadata {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_rate: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeResult {
    pub path: String,
    pub file_size_bytes: u64,
    pub modified_time_ms: u64,
    pub format_name: String,
    pub duration_ms: u64,
    pub preview_compatibility: PreviewCompatibility,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<MediaVideoMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<MediaAudioMetadata>,
}

#[derive(Debug, Deserialize)]
struct FfprobeRawOutput {
    format: Option<FfprobeRawFormat>,
    #[serde(default)]
    streams: Vec<FfprobeRawStream>,
}

#[derive(Debug, Deserialize)]
struct FfprobeRawFormat {
    format_name: Option<String>,
    duration: Option<String>,
    size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeRawStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    pix_fmt: Option<String>,
    color_space: Option<String>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    sample_rate: Option<String>,
    channels: Option<u32>,
    bit_rate: Option<String>,
    duration: Option<String>,
}

/// Runs `ffprobe` on a validated local media file and parses structured metadata.
pub async fn run_ffprobe(ffprobe_bin: &Path, source_path: &Path) -> Result<MediaProbeResult, EngineError> {
    let fs_meta = tokio::fs::metadata(source_path).await.map_err(|e| {
        EngineError::NotFound(format!("Cannot inspect '{}': {e}", source_path.display()))
    })?;
    let file_size_bytes = fs_meta.len();
    let modified_time_ms = fs_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut cmd = Command::new(ffprobe_bin);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(source_path)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    configure_hidden_command(&mut cmd);

    let output = cmd.output().await.map_err(|e| {
        EngineError::MediaProbeFailed(format!("Failed to spawn ffprobe: {e}"))
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(EngineError::MediaProbeFailed(if stderr.is_empty() {
            format!("ffprobe exited with status {}", output.status)
        } else {
            stderr
        }));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ffprobe_json(
        &stdout,
        &source_path.to_string_lossy(),
        file_size_bytes,
        modified_time_ms,
    )
}

/// Parses raw FFprobe JSON stdout into a strongly typed `MediaProbeResult`.
pub fn parse_ffprobe_json(
    json_str: &str,
    path: &str,
    file_size_bytes: u64,
    modified_time_ms: u64,
) -> Result<MediaProbeResult, EngineError> {
    let raw: FfprobeRawOutput = serde_json::from_str(json_str)
        .map_err(|e| EngineError::MediaProbeFailed(format!("Invalid FFprobe JSON output: {e}")))?;

    let format = raw
        .format
        .ok_or_else(|| EngineError::MediaProbeFailed("FFprobe output missing format block.".into()))?;

    let format_name = format
        .format_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();

    let resolved_size = format
        .size
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(file_size_bytes);

    let video_stream = raw
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = raw
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    if video_stream.is_none() && audio_stream.is_none() {
        return Err(EngineError::UnsupportedFormat(
            "Media file contains neither video nor audio streams.".into(),
        ));
    }

    let video = video_stream.and_then(parse_video_metadata);
    let audio = audio_stream.and_then(parse_audio_metadata);

    let duration_ms = parse_duration_ms(format.duration.as_deref())
        .or_else(|| video_stream.and_then(|s| parse_duration_ms(s.duration.as_deref())))
        .or_else(|| audio_stream.and_then(|s| parse_duration_ms(s.duration.as_deref())))
        .unwrap_or(0);

    let preview_compatibility = evaluate_preview_compatibility(&format_name, video.as_ref());

    Ok(MediaProbeResult {
        path: path.to_string(),
        file_size_bytes: resolved_size,
        modified_time_ms,
        format_name,
        duration_ms,
        preview_compatibility,
        video,
        audio,
    })
}

fn parse_video_metadata(stream: &FfprobeRawStream) -> Option<MediaVideoMetadata> {
    let width = stream.width.filter(|&w| w > 0)?;
    let height = stream.height.filter(|&h| h > 0)?;
    let codec = stream
        .codec_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();

    let (r_num, r_den, r_fps) = stream
        .r_frame_rate
        .as_deref()
        .and_then(parse_rational_fps)
        .unwrap_or((30, 1, 30.0));

    let avg_fps = stream
        .avg_frame_rate
        .as_deref()
        .and_then(parse_rational_fps);

    let (frame_rate_num, frame_rate_den, fps, is_vfr) = match avg_fps {
        Some((a_num, a_den, a_val)) if (r_fps - a_val).abs() / a_val.max(0.001) > 0.01 => {
            (a_num, a_den, a_val, true)
        }
        Some((a_num, a_den, a_val)) => (a_num, a_den, a_val, false),
        None => (r_num, r_den, r_fps, false),
    };

    Some(MediaVideoMetadata {
        codec,
        width,
        height,
        frame_rate_num,
        frame_rate_den,
        fps,
        is_vfr,
        pixel_format: non_empty_string(stream.pix_fmt.as_deref()),
        color_space: non_empty_string(stream.color_space.as_deref()),
        bit_rate: stream
            .bit_rate
            .as_deref()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&b| b > 0),
    })
}

fn parse_audio_metadata(stream: &FfprobeRawStream) -> Option<MediaAudioMetadata> {
    let sample_rate = stream
        .sample_rate
        .as_deref()
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|&sr| sr > 0)?;
    let channels = stream.channels.filter(|&c| c > 0)?;
    let codec = stream
        .codec_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();

    Some(MediaAudioMetadata {
        codec,
        sample_rate,
        channels,
        bit_rate: stream
            .bit_rate
            .as_deref()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&b| b > 0),
    })
}

fn evaluate_preview_compatibility(
    format_name: &str,
    video: Option<&MediaVideoMetadata>,
) -> PreviewCompatibility {
    let Some(v) = video else {
        return PreviewCompatibility::Native;
    };

    let codec = v.codec.to_lowercase();
    let fmt = format_name.to_lowercase();
    let pix = v.pixel_format.as_deref().unwrap_or("").to_lowercase();

    let unsupported_container =
        fmt.contains("matroska") || fmt.contains("avi") || fmt.contains("mpegts");
    let intermediate_codec =
        codec == "prores" || codec == "dnxhd" || codec == "ffv1" || codec == "rawvideo";
    let ten_bit = pix.contains("10le") || pix.contains("10be") || pix.contains("12le");

    if unsupported_container || intermediate_codec || ten_bit {
        return PreviewCompatibility::ProxyRequired;
    }

    if codec != "h264" || v.is_vfr || v.height > 1080 {
        return PreviewCompatibility::ProxyRecommended;
    }

    PreviewCompatibility::Native
}

fn parse_rational_fps(raw: &str) -> Option<(u32, u32, f64)> {
    let trimmed = raw.trim();
    if let Some((num_str, den_str)) = trimmed.split_once('/') {
        let num = num_str.trim().parse::<u32>().ok()?;
        let den = den_str.trim().parse::<u32>().ok()?;
        if num == 0 || den == 0 {
            return None;
        }
        return Some((num, den, f64::from(num) / f64::from(den)));
    }
    let val = trimmed.parse::<u32>().ok().filter(|&n| n > 0)?;
    Some((val, 1, f64::from(val)))
}

fn parse_duration_ms(raw: Option<&str>) -> Option<u64> {
    let seconds = raw?.trim().parse::<f64>().ok()?;
    if !seconds.is_finite() || seconds < 0.0 {
        return None;
    }
    Some((seconds * 1000.0).round() as u64)
}

fn non_empty_string(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty() && *s != "unknown")
        .map(ToOwned::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cfr_h264_mp4_as_native_preview() {
        let json = r#"{
            "format": { "format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "12.500000", "size": "2048000" },
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "pix_fmt": "yuv420p",
                    "r_frame_rate": "30000/1001",
                    "avg_frame_rate": "30000/1001",
                    "bit_rate": "5000000"
                },
                {
                    "codec_type": "audio",
                    "codec_name": "aac",
                    "sample_rate": "48000",
                    "channels": 2,
                    "bit_rate": "192000"
                }
            ]
        }"#;

        let res = parse_ffprobe_json(json, r"D:\Videos\clip.mp4", 0, 1000).expect("valid probe");
        assert_eq!(res.duration_ms, 12500);
        assert_eq!(res.preview_compatibility, PreviewCompatibility::Native);
        let v = res.video.expect("video metadata");
        assert!(!v.is_vfr);
        assert_eq!(v.frame_rate_num, 30000);
        assert_eq!(v.frame_rate_den, 1001);
        assert_eq!(res.audio.expect("audio metadata").sample_rate, 48000);
    }

    #[test]
    fn detects_vfr_phone_footage_and_requires_proxy_for_prores_mkv() {
        let vfr_json = r#"{
            "format": { "format_name": "mp4", "duration": "5.0" },
            "streams": [{
                "codec_type": "video",
                "codec_name": "h264",
                "width": 1080,
                "height": 1920,
                "pix_fmt": "yuv420p",
                "r_frame_rate": "60/1",
                "avg_frame_rate": "29750/1000"
            }]
        }"#;
        let vfr = parse_ffprobe_json(vfr_json, "phone.mp4", 100, 10).expect("vfr probe");
        assert!(vfr.video.expect("video").is_vfr);
        assert_eq!(vfr.preview_compatibility, PreviewCompatibility::ProxyRecommended);

        let prores_json = r#"{
            "format": { "format_name": "matroska,webm", "duration": "8.0" },
            "streams": [{
                "codec_type": "video",
                "codec_name": "prores",
                "width": 3840,
                "height": 2160,
                "pix_fmt": "yuv422p10le",
                "r_frame_rate": "24/1",
                "avg_frame_rate": "24/1"
            }]
        }"#;
        let prores = parse_ffprobe_json(prores_json, "raw.mkv", 100, 10).expect("prores probe");
        assert_eq!(prores.preview_compatibility, PreviewCompatibility::ProxyRequired);
    }
}

