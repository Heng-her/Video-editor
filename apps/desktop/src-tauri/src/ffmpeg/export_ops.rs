use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::EngineError;
use crate::ffmpeg::discovery::{discover_fonts_dir, BinaryPaths, FFmpegCapabilities};
use crate::ffmpeg::khmer_ass::{
    build_libass_video_filter, build_timed_khmer_ass_script, SubtitleCuePayload,
    SubtitleDisplayModePayload,
};
use crate::ffmpeg::probe::run_ffprobe;
use crate::ffmpeg::runner::{
    run_ffmpeg_job, JobProgressEvent, JobRegistry, JobTempDir, ProgressStage,
};
use crate::ffmpeg::{is_non_empty_file, to_even_dimension};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportContainerFormat {
    Mp4,
    Mov,
    Webm,
    Mp3,
    Wav,
    Aac,
    Flac,
    M4a,
}

impl ExportContainerFormat {
    pub fn is_audio(self) -> bool {
        matches!(
            self,
            Self::Mp3 | Self::Wav | Self::Aac | Self::Flac | Self::M4a
        )
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Mov => "mov",
            Self::Webm => "webm",
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::Aac => "aac",
            Self::Flac => "flac",
            Self::M4a => "m4a",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum VideoEncoderChoice {
    #[serde(rename = "libx264")]
    Libx264,
    #[serde(rename = "libx265")]
    Libx265,
    #[serde(rename = "h264_nvenc")]
    H264Nvenc,
    #[serde(rename = "hevc_nvenc")]
    HevcNvenc,
    #[serde(rename = "h264_videotoolbox")]
    H264Videotoolbox,
    #[serde(rename = "h264_vaapi")]
    H264Vaapi,
    #[serde(rename = "libvpx_vp9")]
    LibvpxVp9,
}

impl VideoEncoderChoice {
    pub fn as_ffmpeg_name(self) -> &'static str {
        match self {
            Self::Libx264 => "libx264",
            Self::Libx265 => "libx265",
            Self::H264Nvenc => "h264_nvenc",
            Self::HevcNvenc => "hevc_nvenc",
            Self::H264Videotoolbox => "h264_videotoolbox",
            Self::H264Vaapi => "h264_vaapi",
            Self::LibvpxVp9 => "libvpx-vp9",
        }
    }

    pub fn is_hardware(self) -> bool {
        matches!(
            self,
            Self::H264Nvenc | Self::HevcNvenc | Self::H264Videotoolbox | Self::H264Vaapi
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum ResolutionPreset {
    #[serde(rename = "source")]
    Source,
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "1440p")]
    P1440,
    #[serde(rename = "2160p")]
    P2160,
    #[serde(rename = "custom")]
    Custom,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettingsPayload {
    #[serde(default = "default_format")]
    pub format: ExportContainerFormat,
    #[serde(default = "default_encoder")]
    pub video_encoder: VideoEncoderChoice,
    #[serde(default = "default_true")]
    pub allow_hardware_fallback: bool,
    #[serde(default = "default_resolution")]
    pub resolution_preset: ResolutionPreset,
    pub custom_width: Option<u32>,
    pub custom_height: Option<u32>,
    #[serde(default = "default_true")]
    pub preserve_source_fps: bool,
    pub target_fps: Option<f64>,
    #[serde(default = "default_crf")]
    pub crf: u32,
    #[serde(default = "default_audio_bitrate")]
    pub audio_bitrate_kbps: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetProxyPayload {
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetPayload {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub original_path: String,
    pub proxy: Option<ProjectAssetProxyPayload>,
    #[serde(default)]
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectClipPayload {
    pub asset_id: Option<String>,
    pub kind: String,
    #[serde(default)]
    pub timeline_start_ms: u64,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub source_in_ms: u64,
    #[serde(default)]
    pub source_out_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrackPayload {
    pub kind: String,
    #[serde(default)]
    pub order: u32,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub clips: Vec<ProjectClipPayload>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTimelinePayload {
    #[serde(default)]
    pub tracks: Vec<ProjectTrackPayload>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocumentExportPayload {
    pub assets: Vec<ProjectAssetPayload>,
    pub timeline: ProjectTimelinePayload,
    pub export_settings: ExportSettingsPayload,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJobRequestPayload {
    pub job_id: String,
    pub project: ProjectDocumentExportPayload,
    pub output_path: String,
    pub settings: Option<ExportSettingsPayload>,
    pub subtitle_cues: Option<Vec<SubtitleCuePayload>>,
    pub subtitle_display_mode: Option<SubtitleDisplayModePayload>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportVerificationResult {
    pub output_path: String,
    pub file_size_bytes: u64,
    pub duration_ms: u64,
    pub encoder_used: String,
    pub used_hardware_fallback: bool,
    pub verified: bool,
}

#[derive(Debug, Clone)]
pub struct ResolvedExportSource {
    pub raw_original_path: String,
    pub trim_in_ms: Option<u64>,
    pub trim_duration_ms: Option<u64>,
    pub still_duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct AudioTargetSpec {
    pub(crate) muxer: &'static str,
    pub(crate) codec: &'static str,
    pub(crate) supports_bitrate: bool,
    pub(crate) faststart: bool,
}

#[derive(Debug, Clone, Copy)]
struct VideoContainerSpec {
    muxer: &'static str,
    audio_codec: &'static str,
    faststart: bool,
}

fn default_format() -> ExportContainerFormat {
    ExportContainerFormat::Mp4
}
fn default_encoder() -> VideoEncoderChoice {
    VideoEncoderChoice::Libx264
}
fn default_resolution() -> ResolutionPreset {
    ResolutionPreset::Source
}
fn default_true() -> bool {
    true
}
fn default_crf() -> u32 {
    18
}
fn default_audio_bitrate() -> u32 {
    192
}

pub(crate) fn audio_target_spec(format: ExportContainerFormat) -> Option<AudioTargetSpec> {
    match format {
        ExportContainerFormat::Mp3 => Some(AudioTargetSpec {
            muxer: "mp3",
            codec: "libmp3lame",
            supports_bitrate: true,
            faststart: false,
        }),
        ExportContainerFormat::Wav => Some(AudioTargetSpec {
            muxer: "wav",
            codec: "pcm_s16le",
            supports_bitrate: false,
            faststart: false,
        }),
        ExportContainerFormat::Aac => Some(AudioTargetSpec {
            muxer: "adts",
            codec: "aac",
            supports_bitrate: true,
            faststart: false,
        }),
        ExportContainerFormat::Flac => Some(AudioTargetSpec {
            muxer: "flac",
            codec: "flac",
            supports_bitrate: false,
            faststart: false,
        }),
        ExportContainerFormat::M4a => Some(AudioTargetSpec {
            muxer: "ipod",
            codec: "aac",
            supports_bitrate: true,
            faststart: true,
        }),
        ExportContainerFormat::Mp4 | ExportContainerFormat::Mov | ExportContainerFormat::Webm => {
            None
        }
    }
}

fn video_container_spec(format: ExportContainerFormat) -> Option<VideoContainerSpec> {
    match format {
        ExportContainerFormat::Mp4 => Some(VideoContainerSpec {
            muxer: "mp4",
            audio_codec: "aac",
            faststart: true,
        }),
        ExportContainerFormat::Mov => Some(VideoContainerSpec {
            muxer: "mov",
            audio_codec: "aac",
            faststart: true,
        }),
        ExportContainerFormat::Webm => Some(VideoContainerSpec {
            muxer: "webm",
            audio_codec: "libopus",
            faststart: false,
        }),
        _ => None,
    }
}

/// Computes aspect-preserving even export dimensions matching TypeScript `evaluateExportResolution`.
pub fn compute_export_dimensions(
    source_width: u32,
    source_height: u32,
    preset: ResolutionPreset,
    custom_width: Option<u32>,
    custom_height: Option<u32>,
) -> Result<(u32, u32), EngineError> {
    if source_width == 0 || source_height == 0 {
        return Err(EngineError::Validation(
            "Source video dimensions must be positive.".into(),
        ));
    }

    match preset {
        ResolutionPreset::Source => Ok((
            to_even_dimension(f64::from(source_width)),
            to_even_dimension(f64::from(source_height)),
        )),
        ResolutionPreset::Custom => {
            let w = custom_width.ok_or_else(|| {
                EngineError::Validation(
                    "customWidth is required when resolutionPreset is custom.".into(),
                )
            })?;
            let h = custom_height.ok_or_else(|| {
                EngineError::Validation(
                    "customHeight is required when resolutionPreset is custom.".into(),
                )
            })?;
            if w == 0 || h == 0 || w % 2 != 0 || h % 2 != 0 {
                return Err(EngineError::Validation(
                    "Custom export dimensions must be positive even integers.".into(),
                ));
            }
            Ok((w, h))
        }
        ResolutionPreset::P720
        | ResolutionPreset::P1080
        | ResolutionPreset::P1440
        | ResolutionPreset::P2160 => {
            let target_short_side = match preset {
                ResolutionPreset::P720 => 720,
                ResolutionPreset::P1080 => 1080,
                ResolutionPreset::P1440 => 1440,
                ResolutionPreset::P2160 => 2160,
                ResolutionPreset::Source | ResolutionPreset::Custom => unreachable!(),
            };
            if source_width >= source_height {
                let target_width = to_even_dimension(
                    (f64::from(target_short_side) * f64::from(source_width))
                        / f64::from(source_height),
                );
                Ok((target_width, target_short_side))
            } else {
                let target_height = to_even_dimension(
                    (f64::from(target_short_side) * f64::from(source_height))
                        / f64::from(source_width),
                );
                Ok((target_short_side, target_height))
            }
        }
    }
}

/// Resolves the active source asset (and optional timeline clip trim window) from a project snapshot.
pub fn resolve_export_source(
    project: &ProjectDocumentExportPayload,
    format: ExportContainerFormat,
) -> Result<ResolvedExportSource, EngineError> {
    let want_audio = format.is_audio();

    let mut ordered_tracks: Vec<&ProjectTrackPayload> = project
        .timeline
        .tracks
        .iter()
        .filter(|track| track.visible)
        .collect();
    ordered_tracks.sort_by_key(|track| track.order);

    for track in &ordered_tracks {
        let mut clips: Vec<&ProjectClipPayload> = track
            .clips
            .iter()
            .filter(|clip| clip.kind != "text" && clip.asset_id.is_some())
            .collect();
        clips.sort_by_key(|clip| clip.timeline_start_ms);

        for clip in clips {
            let Some(asset_id) = clip.asset_id.as_deref() else {
                continue;
            };
            let Some(asset) = project.assets.iter().find(|a| a.id == asset_id) else {
                continue;
            };
            if !want_audio && asset.kind == "audio" {
                continue;
            }
            if want_audio && asset.kind == "image" {
                continue;
            }

            let is_trimmed = clip.source_out_ms > clip.source_in_ms
                && (clip.source_in_ms > 0
                    || (asset.duration_ms > 0 && clip.source_out_ms < asset.duration_ms));
            return Ok(ResolvedExportSource {
                raw_original_path: asset.original_path.clone(),
                trim_in_ms: is_trimmed.then_some(clip.source_in_ms),
                trim_duration_ms: is_trimmed
                    .then_some(clip.source_out_ms.saturating_sub(clip.source_in_ms)),
                still_duration_ms: (asset.kind == "image").then_some(clip.duration_ms.max(1000)),
            });
        }
    }

    // Phase 1 fallback when project timeline has no clips yet: pick first matching asset in library.
    let fallback_asset = project
        .assets
        .iter()
        .find(|asset| {
            if want_audio {
                asset.kind == "video" || asset.kind == "audio"
            } else {
                asset.kind == "video" || asset.kind == "image"
            }
        })
        .or_else(|| project.assets.first())
        .ok_or_else(|| {
            EngineError::Validation(
                "No media assets found in the project to export or convert.".into(),
            )
        })?;

    if !want_audio && fallback_asset.kind == "audio" {
        return Err(EngineError::UnsupportedFormat(
            "Cannot export a video container from an audio-only asset. Choose MP3, WAV, AAC, FLAC, or M4A."
                .into(),
        ));
    }
    if want_audio && fallback_asset.kind == "image" {
        return Err(EngineError::UnsupportedFormat(
            "Cannot extract audio from a static image asset.".into(),
        ));
    }

    Ok(ResolvedExportSource {
        raw_original_path: fallback_asset.original_path.clone(),
        trim_in_ms: None,
        trim_duration_ms: None,
        still_duration_ms: (fallback_asset.kind == "image").then_some(5000),
    })
}

/// Collects every original and proxy file path declared by the project so exports can never overwrite them.
pub fn collect_protected_input_paths(project: &ProjectDocumentExportPayload) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for asset in &project.assets {
        let trimmed = asset.original_path.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed));
        }
        if let Some(proxy) = &asset.proxy {
            let proxy_trimmed = proxy.path.trim();
            if !proxy_trimmed.is_empty() {
                paths.push(PathBuf::from(proxy_trimmed));
            }
        }
    }
    paths
}

/// Chooses initial video encoder + whether fallback to CPU libx264 occurred during selection.
pub fn resolve_video_encoder_selection(
    format: ExportContainerFormat,
    requested: VideoEncoderChoice,
    allow_hardware_fallback: bool,
    available_encoders: &[String],
) -> Result<(String, bool), EngineError> {
    if format == ExportContainerFormat::Webm {
        if available_encoders.iter().any(|enc| enc == "libvpx-vp9") {
            return Ok(("libvpx-vp9".into(), false));
        }
        if available_encoders.iter().any(|enc| enc == "libvpx") {
            return Ok(("libvpx".into(), false));
        }
        return Err(EngineError::UnsupportedFormat(
            "WebM export requires libvpx-vp9 or libvpx in this FFmpeg build.".into(),
        ));
    }

    let req_name = requested.as_ffmpeg_name();
    if available_encoders.iter().any(|enc| enc == req_name) {
        return Ok((req_name.to_string(), false));
    }

    if requested.is_hardware() && allow_hardware_fallback {
        if available_encoders.iter().any(|enc| enc == "libx264") {
            return Ok(("libx264".into(), true));
        }
    } else if !requested.is_hardware()
        && allow_hardware_fallback
        && available_encoders.iter().any(|enc| enc == "libx264")
    {
        return Ok(("libx264".into(), false));
    }

    Err(EngineError::UnsupportedFormat(format!(
        "Requested video encoder '{req_name}' is unavailable on this system."
    )))
}

fn append_trim_args(args: &mut Vec<String>, trim_in_ms: Option<u64>, trim_dur_ms: Option<u64>) {
    if let Some(in_ms) = trim_in_ms {
        args.push("-ss".into());
        args.push(format!("{:.3}", in_ms as f64 / 1000.0));
    }
    if let Some(dur_ms) = trim_dur_ms {
        args.push("-t".into());
        args.push(format!("{:.3}", dur_ms as f64 / 1000.0));
    }
}

fn append_video_encoder_args(args: &mut Vec<String>, encoder: &str, crf: u32) {
    let clamped_crf = crf.min(51);
    args.push("-c:v".into());
    args.push(encoder.to_string());

    match encoder {
        "libx264" => {
            args.extend([
                "-preset".into(),
                "medium".into(),
                "-crf".into(),
                clamped_crf.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "libx265" => {
            args.extend([
                "-preset".into(),
                "medium".into(),
                "-crf".into(),
                clamped_crf.to_string(),
                "-tag:v".into(),
                "hvc1".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "libvpx-vp9" | "libvpx" => {
            args.extend([
                "-crf".into(),
                clamped_crf.to_string(),
                "-b:v".into(),
                "0".into(),
                "-row-mt".into(),
                "1".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "h264_nvenc" | "hevc_nvenc" => {
            args.extend([
                "-preset".into(),
                "p4".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                clamped_crf.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "h264_qsv" => {
            args.extend([
                "-global_quality".into(),
                clamped_crf.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "h264_amf" => {
            args.extend([
                "-rc".into(),
                "cqp".into(),
                "-qp_i".into(),
                clamped_crf.to_string(),
                "-qp_p".into(),
                clamped_crf.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        "h264_videotoolbox" => {
            // Map CRF 0..51 inversely into VideoToolbox 1..100 quality scale.
            let vt_q = (100u32.saturating_sub(clamped_crf * 2)).clamp(20, 95);
            args.extend([
                "-q:v".into(),
                vt_q.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
        _ => {
            args.extend(["-pix_fmt".into(), "yuv420p".into()]);
        }
    }
}

pub fn build_audio_export_args(
    source_path: &Path,
    staging_path: &Path,
    format: ExportContainerFormat,
    audio_bitrate_kbps: u32,
    trim_in_ms: Option<u64>,
    trim_dur_ms: Option<u64>,
) -> Result<(Vec<String>, &'static str), EngineError> {
    let spec = audio_target_spec(format).ok_or_else(|| {
        EngineError::Validation(format!("Format '{format:?}' is not an audio format."))
    })?;
    let clamped_kbps = audio_bitrate_kbps.clamp(64, 512);

    let mut args = vec!["-loglevel".to_string(), "error".to_string()];
    append_trim_args(&mut args, trim_in_ms, trim_dur_ms);
    args.extend([
        "-i".into(),
        source_path.to_string_lossy().into_owned(),
        "-vn".into(),
        "-map".into(),
        "0:a:0".into(),
        "-c:a".into(),
        spec.codec.into(),
    ]);

    if spec.supports_bitrate {
        args.push("-b:a".into());
        args.push(format!("{clamped_kbps}k"));
    }

    if spec.faststart {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    args.extend([
        "-f".into(),
        spec.muxer.into(),
        "-y".into(),
        staging_path.to_string_lossy().into_owned(),
    ]);

    Ok((args, spec.codec))
}

#[allow(clippy::too_many_arguments)]
pub fn build_video_export_args(
    source_path: &Path,
    staging_path: &Path,
    format: ExportContainerFormat,
    encoder: &str,
    settings: &ExportSettingsPayload,
    has_audio_stream: bool,
    source_width: u32,
    source_height: u32,
    target_width: u32,
    target_height: u32,
    trim_in_ms: Option<u64>,
    trim_dur_ms: Option<u64>,
    still_duration_ms: Option<u64>,
    subtitle_filter: Option<&str>,
) -> Result<Vec<String>, EngineError> {
    let spec = video_container_spec(format).ok_or_else(|| {
        EngineError::Validation(format!("Format '{format:?}' is not a video format."))
    })?;
    let clamped_kbps = settings.audio_bitrate_kbps.clamp(64, 512);

    let mut args = vec!["-loglevel".to_string(), "error".to_string()];

    if let Some(still_ms) = still_duration_ms {
        let fps = if settings.preserve_source_fps {
            30.0
        } else {
            settings.target_fps.unwrap_or(30.0).clamp(1.0, 240.0)
        };
        args.extend([
            "-loop".into(),
            "1".into(),
            "-framerate".into(),
            format!("{fps:.3}"),
            "-t".into(),
            format!("{:.3}", still_ms as f64 / 1000.0),
            "-i".into(),
            source_path.to_string_lossy().into_owned(),
        ]);
    } else {
        append_trim_args(&mut args, trim_in_ms, trim_dur_ms);
        args.extend([
            "-i".into(),
            source_path.to_string_lossy().into_owned(),
        ]);
    }

    args.extend(["-map".into(), "0:v:0".into()]);
    if has_audio_stream && still_duration_ms.is_none() {
        args.extend(["-map".into(), "0:a:0?".into()]);
    }

    let mut vf_parts: Vec<String> = Vec::new();
    if target_width != source_width || target_height != source_height {
        vf_parts.push(format!("scale={target_width}:{target_height}:flags=lanczos"));
    }
    if let Some(sub_filter) = subtitle_filter {
        let trimmed = sub_filter.trim();
        if !trimmed.is_empty() {
            vf_parts.push(trimmed.to_string());
        }
    }
    if !vf_parts.is_empty() {
        args.push("-vf".into());
        args.push(vf_parts.join(","));
    }

    append_video_encoder_args(&mut args, encoder, settings.crf);

    if !settings.preserve_source_fps {
        if let Some(fps) = settings.target_fps {
            if fps.is_finite() && fps > 0.0 && fps <= 240.0 {
                args.extend(["-r".into(), format!("{fps:.3}")]);
            }
        }
    }

    if has_audio_stream && still_duration_ms.is_none() {
        args.extend([
            "-c:a".into(),
            spec.audio_codec.into(),
            "-b:a".into(),
            format!("{clamped_kbps}k"),
        ]);
    }

    if spec.faststart {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    args.extend([
        "-f".into(),
        spec.muxer.into(),
        "-y".into(),
        staging_path.to_string_lossy().into_owned(),
    ]);

    Ok(args)
}

/// Verifies an exported file on disk using filesystem metadata and FFprobe before claiming success.
pub async fn verify_exported_file(
    binaries: &BinaryPaths,
    output_path: &Path,
    expect_audio_only: Option<bool>,
    encoder_used: Option<String>,
    used_hardware_fallback: bool,
    expected_duration_ms: Option<u64>,
) -> Result<ExportVerificationResult, EngineError> {
    if !is_non_empty_file(output_path).await {
        return Err(EngineError::ExportVerificationFailed(format!(
            "Exported output file '{}' is missing or empty.",
            output_path.display()
        )));
    }

    let probe = run_ffprobe(&binaries.ffprobe, output_path).await?;
    if probe.file_size_bytes == 0 {
        return Err(EngineError::ExportVerificationFailed(
            "Exported output file has zero bytes.".into(),
        ));
    }

    match expect_audio_only {
        Some(true) => {
            if probe.audio.is_none() {
                return Err(EngineError::ExportVerificationFailed(
                    "Converted audio file does not contain a valid audio stream.".into(),
                ));
            }
            if probe.video.is_some() {
                return Err(EngineError::ExportVerificationFailed(
                    "Audio-only conversion unexpectedly contains a video stream.".into(),
                ));
            }
        }
        Some(false) => {
            if probe.video.is_none() {
                return Err(EngineError::ExportVerificationFailed(
                    "Exported video file does not contain a valid video stream.".into(),
                ));
            }
        }
        None => {
            if probe.video.is_none() && probe.audio.is_none() {
                return Err(EngineError::ExportVerificationFailed(
                    "Exported file contains neither video nor audio streams.".into(),
                ));
            }
        }
    }

    if expected_duration_ms.unwrap_or(0) > 500 && probe.duration_ms == 0 {
        return Err(EngineError::ExportVerificationFailed(
            "Exported media file reported zero duration during FFprobe verification.".into(),
        ));
    }

    let resolved_encoder = encoder_used
        .or_else(|| probe.video.as_ref().map(|v| v.codec.clone()))
        .or_else(|| probe.audio.as_ref().map(|a| a.codec.clone()))
        .unwrap_or_else(|| "unknown".into());

    Ok(ExportVerificationResult {
        output_path: output_path.to_string_lossy().into_owned(),
        file_size_bytes: probe.file_size_bytes,
        duration_ms: probe.duration_ms,
        encoder_used: resolved_encoder,
        used_hardware_fallback,
        verified: true,
    })
}

/// Runs desktop export or video-to-audio extraction atomically via staging `.part` file + FFprobe verification.
#[allow(clippy::too_many_arguments)]
pub async fn run_desktop_export<F>(
    binaries: &BinaryPaths,
    capabilities: &FFmpegCapabilities,
    resource_dir: Option<&Path>,
    job_id: &str,
    source_path: &Path,
    output_path: &Path,
    source_plan: &ResolvedExportSource,
    settings: &ExportSettingsPayload,
    subtitle_cues: Option<&[SubtitleCuePayload]>,
    subtitle_display_mode: SubtitleDisplayModePayload,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<ExportVerificationResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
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
        message: Some("Inspecting source streams...".into()),
    });

    let source_probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    let expected_total_ms = source_plan
        .trim_duration_ms
        .or(source_plan.still_duration_ms)
        .unwrap_or(source_probe.duration_ms);

    let staging_path = make_staging_export_path(output_path, job_id, settings.format.extension());
    let temp_guard = JobTempDir::create(job_id)?;

    let (encoder_used, used_hardware_fallback) = if settings.format.is_audio() {
        if source_probe.audio.is_none() {
            return Err(EngineError::UnsupportedFormat(
                "Selected video or media file has no audio track to extract or convert.".into(),
            ));
        }

        on_progress(JobProgressEvent {
            job_id: job_id.to_string(),
            stage: ProgressStage::Rendering,
            percent: 0.0,
            processed_ms: 0,
            total_ms: expected_total_ms,
            eta_seconds: None,
            fps: None,
            speed: None,
            output_bytes: None,
            message: Some(format!(
                "Converting audio to {}...",
                settings.format.extension().to_uppercase()
            )),
        });

        let (args, codec_name) = build_audio_export_args(
            source_path,
            &staging_path,
            settings.format,
            settings.audio_bitrate_kbps,
            source_plan.trim_in_ms,
            source_plan.trim_duration_ms,
        )?;

        let run_res = run_ffmpeg_job(
            &binaries.ffmpeg,
            job_id,
            ProgressStage::Rendering,
            &args,
            temp_guard.path(),
            Some(&staging_path),
            expected_total_ms,
            registry,
            |ev| on_progress(ev),
        )
        .await;

        if let Err(err) = run_res {
            let _ = tokio::fs::remove_file(&staging_path).await;
            return Err(err);
        }

        (codec_name.to_string(), false)
    } else {
        let video_meta = source_probe.video.as_ref().ok_or_else(|| {
            EngineError::UnsupportedFormat(
                "Cannot export a video file from an audio-only source.".into(),
            )
        })?;

        let (target_w, target_h) = compute_export_dimensions(
            video_meta.width,
            video_meta.height,
            settings.resolution_preset,
            settings.custom_width,
            settings.custom_height,
        )?;

        let (selected_encoder, pre_fallback) = resolve_video_encoder_selection(
            settings.format,
            settings.video_encoder,
            settings.allow_hardware_fallback,
            &capabilities.available_video_encoders,
        )?;

        on_progress(JobProgressEvent {
            job_id: job_id.to_string(),
            stage: ProgressStage::Rendering,
            percent: 0.0,
            processed_ms: 0,
            total_ms: expected_total_ms,
            eta_seconds: None,
            fps: None,
            speed: None,
            output_bytes: None,
            message: Some(if pre_fallback {
                "Hardware encoder unavailable; rendering with CPU libx264 fallback...".into()
            } else {
                format!(
                    "Rendering {} ({target_w}x{target_h}, {selected_encoder})...",
                    settings.format.extension().to_uppercase()
                )
            }),
        });

        let has_audio = source_probe.audio.is_some();
        let subtitle_filter: Option<String> = match subtitle_cues {
            Some(cues) if !cues.is_empty() => {
                let fonts_dir = discover_fonts_dir(resource_dir).ok_or_else(|| {
                    EngineError::NotFound(
                        "Bundled NotoSansKhmer font directory was not found for subtitle burn-in."
                            .into(),
                    )
                })?;
                let ass_script = build_timed_khmer_ass_script(
                    cues,
                    subtitle_display_mode,
                    target_w,
                    target_h,
                    source_plan.trim_in_ms,
                    source_plan.trim_duration_ms,
                )?;
                let ass_path = temp_guard.path().join("burnin_subtitles.ass");
                tokio::fs::write(&ass_path, ass_script.as_bytes())
                    .await
                    .map_err(|e| {
                        EngineError::Storage(format!(
                            "Failed to write temporary burn-in ASS subtitle file: {e}"
                        ))
                    })?;
                Some(build_libass_video_filter(&ass_path, &fonts_dir))
            }
            _ => None,
        };

        let primary_args = build_video_export_args(
            source_path,
            &staging_path,
            settings.format,
            &selected_encoder,
            settings,
            has_audio,
            video_meta.width,
            video_meta.height,
            target_w,
            target_h,
            source_plan.trim_in_ms,
            source_plan.trim_duration_ms,
            source_plan.still_duration_ms,
            subtitle_filter.as_deref(),
        )?;

        let primary_res = run_ffmpeg_job(
            &binaries.ffmpeg,
            job_id,
            ProgressStage::Rendering,
            &primary_args,
            temp_guard.path(),
            Some(&staging_path),
            expected_total_ms,
            registry,
            |ev| on_progress(ev),
        )
        .await;

        match primary_res {
            Ok(()) => (selected_encoder, pre_fallback),
            Err(primary_err) => {
                let _ = tokio::fs::remove_file(&staging_path).await;
                let can_retry_cpu = !matches!(primary_err, EngineError::JobCancelled(_))
                    && settings.video_encoder.is_hardware()
                    && selected_encoder != "libx264"
                    && settings.allow_hardware_fallback
                    && settings.format != ExportContainerFormat::Webm;

                if !can_retry_cpu {
                    return Err(primary_err);
                }

                on_progress(JobProgressEvent {
                    job_id: job_id.to_string(),
                    stage: ProgressStage::Rendering,
                    percent: 0.0,
                    processed_ms: 0,
                    total_ms: expected_total_ms,
                    eta_seconds: None,
                    fps: None,
                    speed: None,
                    output_bytes: None,
                    message: Some(
                        "Hardware encoder failed at runtime; retrying with CPU libx264 fallback..."
                            .into(),
                    ),
                });

                let fallback_args = build_video_export_args(
                    source_path,
                    &staging_path,
                    settings.format,
                    "libx264",
                    settings,
                    has_audio,
                    video_meta.width,
                    video_meta.height,
                    target_w,
                    target_h,
                    source_plan.trim_in_ms,
                    source_plan.trim_duration_ms,
                    source_plan.still_duration_ms,
                    subtitle_filter.as_deref(),
                )?;

                if let Err(fallback_err) = run_ffmpeg_job(
                    &binaries.ffmpeg,
                    job_id,
                    ProgressStage::Rendering,
                    &fallback_args,
                    temp_guard.path(),
                    Some(&staging_path),
                    expected_total_ms,
                    registry,
                    |ev| on_progress(ev),
                )
                .await
                {
                    let _ = tokio::fs::remove_file(&staging_path).await;
                    return Err(fallback_err);
                }

                ("libx264".into(), true)
            }
        }
    };

    if !is_non_empty_file(&staging_path).await {
        let _ = tokio::fs::remove_file(&staging_path).await;
        return Err(EngineError::ExportVerificationFailed(
            "FFmpeg finished without writing any output data.".into(),
        ));
    }

    if let Err(err) = tokio::fs::rename(&staging_path, output_path).await {
        let _ = tokio::fs::remove_file(&staging_path).await;
        return Err(EngineError::Storage(format!(
            "Failed to finalize exported file '{}': {err}",
            output_path.display()
        )));
    }

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Verifying,
        percent: 99.0,
        processed_ms: expected_total_ms,
        total_ms: expected_total_ms,
        eta_seconds: None,
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some("Verifying exported output file with FFprobe...".into()),
    });

    let verification = verify_exported_file(
        binaries,
        output_path,
        Some(settings.format.is_audio()),
        Some(encoder_used),
        used_hardware_fallback,
        Some(expected_total_ms),
    )
    .await?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: expected_total_ms,
        total_ms: expected_total_ms,
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: Some(verification.file_size_bytes),
        message: Some("Export verified and completed.".into()),
    });

    Ok(verification)
}

pub(crate) fn make_staging_export_path(output_path: &Path, job_id: &str, ext: &str) -> PathBuf {
    let parent = output_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = output_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("export");
    let safe_job: String = job_id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
        .take(24)
        .collect();
    parent.join(format!(".vfpart.{stem}.{safe_job}.{ext}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::configure_hidden_command;
    use crate::ffmpeg::discovery::{discover_binaries, probe_capabilities};
    use std::sync::Arc;
    use tokio::process::Command;

    #[test]
    fn computes_export_dimensions_preserving_aspect_ratio_and_even_bounds() {
        assert_eq!(
            compute_export_dimensions(1920, 1080, ResolutionPreset::Source, None, None).unwrap(),
            (1920, 1080)
        );
        assert_eq!(
            compute_export_dimensions(1920, 1080, ResolutionPreset::P720, None, None).unwrap(),
            (1280, 720)
        );
        assert_eq!(
            compute_export_dimensions(1080, 1920, ResolutionPreset::P720, None, None).unwrap(),
            (720, 1280)
        );
        assert_eq!(
            compute_export_dimensions(1280, 720, ResolutionPreset::P2160, None, None).unwrap(),
            (3840, 2160)
        );
        assert!(
            compute_export_dimensions(1280, 720, ResolutionPreset::Custom, Some(1001), Some(720))
                .is_err()
        );
    }

    #[tokio::test]
    async fn exports_video_and_extracts_all_audio_formats_without_mutating_source() {
        let binaries = discover_binaries(None).expect("ffmpeg on PATH");
        let caps = probe_capabilities(None).await;
        let work_dir =
            std::env::temp_dir().join(format!("vf_export_ops_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work_dir).expect("create test work dir");

        let source_clip = work_dir.join("source_with_audio.mp4");
        let mut cmd = Command::new(&binaries.ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=640x360:d=1.0",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=1.0",
            "-t",
            "1.0",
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
        assert!(cmd.status().await.expect("create synthetic video").success());

        // Also create a video-only clip with NO audio stream to test audio-extraction rejection.
        let video_only_clip = work_dir.join("video_only.mp4");
        let mut vo_cmd = Command::new(&binaries.ffmpeg);
        vo_cmd
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=320x180:d=0.5",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-y",
            ])
            .arg(&video_only_clip);
        configure_hidden_command(&mut vo_cmd);
        assert!(vo_cmd.status().await.expect("create video-only clip").success());

        let original_bytes = std::fs::read(&source_clip).expect("read original source");
        let registry = Arc::new(JobRegistry::default());

        // 1. Convert Video -> Audio across all 5 Phase-1 audio formats
        let audio_formats = [
            ExportContainerFormat::Mp3,
            ExportContainerFormat::Wav,
            ExportContainerFormat::Aac,
            ExportContainerFormat::Flac,
            ExportContainerFormat::M4a,
        ];

        for fmt in audio_formats {
            let out_audio = work_dir.join(format!("extracted.{}", fmt.extension()));
            let settings = ExportSettingsPayload {
                format: fmt,
                video_encoder: VideoEncoderChoice::Libx264,
                allow_hardware_fallback: true,
                resolution_preset: ResolutionPreset::Source,
                custom_width: None,
                custom_height: None,
                preserve_source_fps: true,
                target_fps: None,
                crf: 18,
                audio_bitrate_kbps: 192,
            };
            let source_plan = ResolvedExportSource {
                raw_original_path: source_clip.to_string_lossy().into_owned(),
                trim_in_ms: None,
                trim_duration_ms: None,
                still_duration_ms: None,
            };
            let mut events = Vec::new();
            let result = run_desktop_export(
                &binaries,
                &caps,
                None,
                &format!("job_audio_{}", fmt.extension()),
                &source_clip,
                &out_audio,
                &source_plan,
                &settings,
                None,
                SubtitleDisplayModePayload::Source,
                &registry,
                |ev| events.push(ev),
            )
            .await
            .unwrap_or_else(|e| panic!("audio conversion to {:?} failed: {e}", fmt));

            assert!(result.verified);
            assert!(result.file_size_bytes > 0);
            assert!(out_audio.is_file());
            assert_eq!(
                events.last().map(|e| e.stage),
                Some(ProgressStage::Completed)
            );
        }

        // 2. Reject audio extraction when video has no audio track
        let no_audio_out = work_dir.join("should_fail.mp3");
        let no_audio_settings = ExportSettingsPayload {
            format: ExportContainerFormat::Mp3,
            video_encoder: VideoEncoderChoice::Libx264,
            allow_hardware_fallback: true,
            resolution_preset: ResolutionPreset::Source,
            custom_width: None,
            custom_height: None,
            preserve_source_fps: true,
            target_fps: None,
            crf: 18,
            audio_bitrate_kbps: 192,
        };
        let vo_plan = ResolvedExportSource {
            raw_original_path: video_only_clip.to_string_lossy().into_owned(),
            trim_in_ms: None,
            trim_duration_ms: None,
            still_duration_ms: None,
        };
        let err_res = run_desktop_export(
            &binaries,
            &caps,
            None,
            "job_no_audio",
            &video_only_clip,
            &no_audio_out,
            &vo_plan,
            &no_audio_settings,
            None,
            SubtitleDisplayModePayload::Source,
            &registry,
            |_| {},
        )
        .await;
        assert!(matches!(err_res, Err(EngineError::UnsupportedFormat(_))));
        assert!(!no_audio_out.exists());

        // 3. Export MP4 video requesting unavailable hardware encoder falls back cleanly to libx264
        let out_mp4 = work_dir.join("exported.mp4");
        let mp4_settings = ExportSettingsPayload {
            format: ExportContainerFormat::Mp4,
            video_encoder: if !caps
                .available_video_encoders
                .iter()
                .any(|e| e == "h264_nvenc")
            {
                VideoEncoderChoice::H264Nvenc
            } else {
                VideoEncoderChoice::Libx264
            },
            allow_hardware_fallback: true,
            resolution_preset: ResolutionPreset::Source,
            custom_width: None,
            custom_height: None,
            preserve_source_fps: true,
            target_fps: None,
            crf: 20,
            audio_bitrate_kbps: 192,
        };
        let source_plan = ResolvedExportSource {
            raw_original_path: source_clip.to_string_lossy().into_owned(),
            trim_in_ms: None,
            trim_duration_ms: None,
            still_duration_ms: None,
        };
        let mp4_res = run_desktop_export(
            &binaries,
            &caps,
            None,
            "job_video_mp4",
            &source_clip,
            &out_mp4,
            &source_plan,
            &mp4_settings,
            Some(&[SubtitleCuePayload {
                id: "cue_1".into(),
                start_ms: 0,
                end_ms: 900,
                text: "សួស្តី VideoForge AI".into(),
                translated_text: Some("Hello VideoForge AI".into()),
            }]),
            SubtitleDisplayModePayload::Bilingual,
            &registry,
            |_| {},
        )
        .await
        .expect("mp4 export succeeds");
        assert!(mp4_res.verified);
        assert!(out_mp4.is_file());
        if !caps
            .available_video_encoders
            .iter()
            .any(|e| e == "h264_nvenc")
        {
            assert!(mp4_res.used_hardware_fallback);
            assert_eq!(mp4_res.encoder_used, "libx264");
        }

        // Source clip must remain completely unmodified
        let after_bytes = std::fs::read(&source_clip).expect("re-read original source");
        assert_eq!(original_bytes, after_bytes);

        std::fs::remove_dir_all(&work_dir).ok();
    }
}

