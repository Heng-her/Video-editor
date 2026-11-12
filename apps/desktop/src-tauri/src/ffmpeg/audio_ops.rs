use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ai::run_deepfilternet_wav_denoise;
use crate::error::EngineError;
use crate::ffmpeg::discovery::{discover_rnnoise_model_path, BinaryPaths};
use crate::ffmpeg::export_ops::{
    audio_target_spec, make_staging_export_path, verify_exported_file, AudioTargetSpec,
    ExportContainerFormat, ExportVerificationResult,
};
use crate::ffmpeg::khmer_ass::escape_ffmpeg_filter_path;
use crate::ffmpeg::probe::run_ffprobe;
use crate::ffmpeg::runner::{
    run_ffmpeg_job, JobProgressEvent, JobRegistry, JobTempDir, ProgressStage,
};
use crate::ffmpeg::is_non_empty_file;

const DFN3_SAMPLE_RATE: u32 = 48_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NoiseReductionEngine {
    Rnnoise,
    FfmpegFft,
    Deepfilternet,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDenoiseOptions {
    pub engine: NoiseReductionEngine,
    #[serde(default = "default_strength_percent")]
    pub strength_percent: u8,
    #[serde(default = "default_true")]
    pub reduce_wind_noise: bool,
    #[serde(default)]
    pub normalize_volume: bool,
    #[serde(default)]
    pub gain_db: f64,
    #[serde(default = "default_true")]
    pub preserve_sample_rate: bool,
}

fn default_strength_percent() -> u8 {
    75
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDenoisePreviewRequest {
    pub job_id: String,
    pub source_path: String,
    pub output_path: String,
    pub options: AudioDenoiseOptions,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDenoisePreviewResult {
    pub output_path: String,
    pub engine_used: NoiseReductionEngine,
    pub sample_rate: u32,
    pub channels: u32,
    pub duration_ms: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDenoiseExportRequest {
    pub job_id: String,
    pub source_path: String,
    pub output_path: String,
    pub options: AudioDenoiseOptions,
}

enum CleanExportTarget {
    Audio {
        ext: String,
        spec: AudioTargetSpec,
    },
    Video {
        ext: String,
        muxer: &'static str,
        audio_codec: &'static str,
        faststart: bool,
    },
}

fn resolve_audio_spec_by_ext(ext: &str) -> Option<AudioTargetSpec> {
    match ext {
        "mp3" => audio_target_spec(ExportContainerFormat::Mp3),
        "wav" => audio_target_spec(ExportContainerFormat::Wav),
        "aac" => audio_target_spec(ExportContainerFormat::Aac),
        "flac" => audio_target_spec(ExportContainerFormat::Flac),
        "m4a" => audio_target_spec(ExportContainerFormat::M4a),
        "ogg" => Some(AudioTargetSpec {
            muxer: "ogg",
            codec: "libvorbis",
            supports_bitrate: true,
            faststart: false,
        }),
        _ => None,
    }
}

fn resolve_clean_export_target(output_path: &Path) -> Result<CleanExportTarget, EngineError> {
    let ext = output_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    if let Some(spec) = resolve_audio_spec_by_ext(&ext) {
        return Ok(CleanExportTarget::Audio { ext, spec });
    }

    match ext.as_str() {
        "mp4" => Ok(CleanExportTarget::Video {
            ext,
            muxer: "mp4",
            audio_codec: "aac",
            faststart: true,
        }),
        "mov" => Ok(CleanExportTarget::Video {
            ext,
            muxer: "mov",
            audio_codec: "aac",
            faststart: true,
        }),
        "mkv" => Ok(CleanExportTarget::Video {
            ext,
            muxer: "matroska",
            audio_codec: "aac",
            faststart: false,
        }),
        "webm" => Ok(CleanExportTarget::Video {
            ext,
            muxer: "webm",
            audio_codec: "libopus",
            faststart: false,
        }),
        _ => Err(EngineError::UnsupportedFormat(format!(
            "Unsupported clean export extension '.{ext}'. Supported video: mp4, mov, mkv, webm; audio: wav, mp3, aac, flac, m4a, ogg."
        ))),
    }
}

fn choose_video_codec_for_container(source_codec: &str, ext: &str) -> &'static str {
    let normalized = source_codec.trim().to_ascii_lowercase();
    match ext {
        "mp4" | "mov" => {
            if matches!(normalized.as_str(), "h264" | "hevc" | "h265") {
                "copy"
            } else {
                "libx264"
            }
        }
        "mkv" => "copy",
        "webm" => {
            if matches!(normalized.as_str(), "vp8" | "vp9" | "av1") {
                "copy"
            } else {
                "libvpx-vp9"
            }
        }
        _ => "libx264",
    }
}

/// Builds post-denoising gain, loudness normalization, resampling, and anti-clipping FFmpeg filters.
pub fn build_post_denoise_filters(
    options: &AudioDenoiseOptions,
    final_sample_rate: u32,
    force_resample: bool,
) -> Vec<String> {
    let safe_sr = final_sample_rate.max(8_000);
    let mut filters = Vec::new();

    let clamped_gain = options.gain_db.clamp(-12.0, 12.0);
    if clamped_gain.abs() >= 0.05 {
        filters.push(format!("volume={clamped_gain:.2}dB"));
    }

    if options.normalize_volume {
        // FFmpeg loudnorm upsamples internally to 192kHz; always resample back after loudnorm.
        filters.push("loudnorm=I=-16:LRA=11:TP=-1.5".to_string());
        filters.push(format!("aresample={safe_sr}"));
    } else if force_resample {
        filters.push(format!("aresample={safe_sr}"));
    }

    // Final hard-clipping safeguard so boost/loudnorm never clips 16-bit PCM output.
    filters.push("alimiter=limit=0.95:attack=5:release=50".to_string());
    filters
}

fn post_denoise_chain_after_48k(options: &AudioDenoiseOptions, source_sample_rate: u32) -> String {
    let target_sr = if options.preserve_sample_rate && source_sample_rate >= 8_000 {
        source_sample_rate
    } else {
        DFN3_SAMPLE_RATE
    };
    let force_resample = options.preserve_sample_rate && source_sample_rate >= 8_000 && source_sample_rate != DFN3_SAMPLE_RATE;
    build_post_denoise_filters(options, target_sr, force_resample).join(",")
}

/// Builds an FFmpeg audio filter graph (`-af`) for RNNoise (`arnndn`) or FFmpeg FFT (`afftdn`).
pub fn build_ffmpeg_denoise_filter_chain(
    options: &AudioDenoiseOptions,
    rnnoise_model_path: Option<&Path>,
    source_sample_rate: u32,
) -> Result<String, EngineError> {
    if options.engine == NoiseReductionEngine::Deepfilternet {
        return Err(EngineError::Validation(
            "DeepFilterNet3 uses the Python ONNX stage rather than a pure FFmpeg denoise filter."
                .into(),
        ));
    }

    let strength = options.strength_percent.min(100);
    let safe_source_sr = source_sample_rate.max(8_000);
    let mut parts: Vec<String> = Vec::new();

    if options.reduce_wind_noise {
        // Strip sub-85Hz wind/mic handling rumble before noise estimation runs.
        parts.push("highpass=f=85".to_string());
    }

    let mut force_resample = false;
    let mut final_sr = if options.preserve_sample_rate {
        safe_source_sr
    } else {
        DFN3_SAMPLE_RATE
    };

    match options.engine {
        NoiseReductionEngine::Rnnoise => {
            let model_path = rnnoise_model_path.ok_or_else(|| {
                EngineError::NotFound(
                    "Bundled RNNoise neural model (bd.rnnn) was not found.".into(),
                )
            })?;
            if !model_path.is_file() {
                return Err(EngineError::NotFound(format!(
                    "RNNoise model file '{}' does not exist.",
                    model_path.display()
                )));
            }

            if strength > 0 {
                if safe_source_sr != DFN3_SAMPLE_RATE {
                    parts.push(format!("aresample={DFN3_SAMPLE_RATE}"));
                    if options.preserve_sample_rate {
                        force_resample = true;
                        final_sr = safe_source_sr;
                    } else {
                        final_sr = DFN3_SAMPLE_RATE;
                    }
                }
                let escaped_model = escape_ffmpeg_filter_path(model_path);
                let mix = (strength as f64 / 100.0).clamp(0.05, 1.0);
                parts.push(format!("arnndn=m='{escaped_model}':mix={mix:.2}"));
            }
        }
        NoiseReductionEngine::FfmpegFft => {
            if !options.preserve_sample_rate && safe_source_sr != DFN3_SAMPLE_RATE {
                force_resample = true;
                final_sr = DFN3_SAMPLE_RATE;
            }
            if strength > 0 {
                let ratio = strength as f64 / 100.0;
                let nr_db = 6.0 + ratio * 34.0;
                let nf_db = -55.0 + ratio * 25.0;
                parts.push(format!("afftdn=nr={nr_db:.1}:nf={nf_db:.1}:tn=1"));
            }
        }
        NoiseReductionEngine::Deepfilternet => unreachable!(),
    }

    parts.extend(build_post_denoise_filters(options, final_sr, force_resample));
    Ok(parts.join(","))
}

fn validate_denoise_options(options: &AudioDenoiseOptions) -> Result<(), EngineError> {
    if !options.gain_db.is_finite() || !(-12.0..=12.0).contains(&options.gain_db) {
        return Err(EngineError::Validation(
            "Audio gain must be between -12 dB and +12 dB.".into(),
        ));
    }
    if options.strength_percent > 100 {
        return Err(EngineError::Validation(
            "Noise reduction strength must be between 0% and 100%.".into(),
        ));
    }
    Ok(())
}

async fn prepare_deepfilternet_cleaned_wav<F>(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    job_id: &str,
    source_path: &Path,
    options: &AudioDenoiseOptions,
    total_ms: u64,
    temp_dir: &Path,
    registry: &JobRegistry,
    on_progress: &mut F,
) -> Result<PathBuf, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let extract_wav = temp_dir.join("dfn_in_48k.wav");
    let cleaned_wav = temp_dir.join("dfn_clean_48k.wav");

    let mut extract_args = vec![
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        source_path.to_string_lossy().into_owned(),
        "-vn".to_string(),
        "-map".to_string(),
        "0:a:0".to_string(),
    ];
    if options.reduce_wind_noise {
        extract_args.extend(["-af".into(), "highpass=f=85".into()]);
    }
    extract_args.extend([
        "-ar".into(),
        DFN3_SAMPLE_RATE.to_string(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-f".into(),
        "wav".into(),
        "-y".into(),
        extract_wav.to_string_lossy().into_owned(),
    ]);

    run_ffmpeg_job(
        &binaries.ffmpeg,
        job_id,
        ProgressStage::Preparing,
        &extract_args,
        temp_dir,
        Some(&extract_wav),
        total_ms,
        registry,
        |mut ev| {
            if ev.stage == ProgressStage::Preparing {
                ev.percent = (2.0 + ev.percent * 0.10).min(12.0);
                ev.message = Some("Extracting 48kHz PCM audio copy for DeepFilterNet3...".into());
            }
            on_progress(ev);
        },
    )
    .await?;

    run_deepfilternet_wav_denoise(
        resource_dir,
        job_id,
        &extract_wav,
        &cleaned_wav,
        options.strength_percent,
        total_ms,
        12.0,
        68.0,
        registry,
        |ev| on_progress(ev),
    )
    .await?;

    if !is_non_empty_file(&cleaned_wav).await {
        return Err(EngineError::AiExecutionFailed(
            "DeepFilterNet3 worker finished without producing a cleaned WAV file.".into(),
        ));
    }

    Ok(cleaned_wav)
}

async fn finalize_staged_file(staging_path: &Path, output_path: &Path) -> Result<(), EngineError> {
    if !is_non_empty_file(staging_path).await {
        let _ = tokio::fs::remove_file(staging_path).await;
        return Err(EngineError::ExportVerificationFailed(
            "FFmpeg finished without writing any denoised audio data.".into(),
        ));
    }

    if let Some(parent) = output_path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            EngineError::Storage(format!(
                "Failed to prepare output directory '{}': {e}",
                parent.display()
            ))
        })?;
    }

    if output_path.exists() {
        let _ = tokio::fs::remove_file(output_path).await;
    }

    if let Err(err) = tokio::fs::rename(staging_path, output_path).await {
        let _ = tokio::fs::remove_file(staging_path).await;
        return Err(EngineError::Storage(format!(
            "Failed to finalize denoised output '{}': {err}",
            output_path.display()
        )));
    }

    Ok(())
}

/// Generates a cleaned WAV copy inside cache so the user can A/B compare Original vs Clean without mutating source media.
pub async fn run_denoise_audio_preview<F>(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    job_id: &str,
    source_path: &Path,
    output_path: &Path,
    options: &AudioDenoiseOptions,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<AudioDenoisePreviewResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    validate_denoise_options(options)?;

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
        message: Some("Inspecting source audio stream...".into()),
    });

    let probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    let audio_meta = probe.audio.ok_or_else(|| {
        EngineError::UnsupportedFormat(
            "Selected file has no audio track to clean or denoise.".into(),
        )
    })?;
    let total_ms = probe.duration_ms.max(1);
    let source_sr = audio_meta.sample_rate.max(8_000);
    let mut warnings = Vec::new();
    if options.strength_percent == 0 && !options.reduce_wind_noise && !options.normalize_volume {
        warnings.push(
            "Noise reduction strength is set to 0%; preview reflects only gain/limiter settings."
                .into(),
        );
    }

    let temp_guard = JobTempDir::create(job_id)?;
    let staging_path = make_staging_export_path(output_path, job_id, "wav");
    if let Some(parent) = output_path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            EngineError::Storage(format!(
                "Failed to prepare preview cache folder '{}': {e}",
                parent.display()
            ))
        })?;
    }

    let final_args = match options.engine {
        NoiseReductionEngine::Deepfilternet => {
            let cleaned_wav = prepare_deepfilternet_cleaned_wav(
                binaries,
                resource_dir,
                job_id,
                source_path,
                options,
                total_ms,
                temp_guard.path(),
                registry,
                &mut on_progress,
            )
            .await?;

            let post_chain = post_denoise_chain_after_48k(options, source_sr);
            vec![
                "-loglevel".to_string(),
                "error".to_string(),
                "-i".to_string(),
                cleaned_wav.to_string_lossy().into_owned(),
                "-af".to_string(),
                post_chain,
                "-c:a".to_string(),
                "pcm_s16le".to_string(),
                "-f".to_string(),
                "wav".to_string(),
                "-y".to_string(),
                staging_path.to_string_lossy().into_owned(),
            ]
        }
        NoiseReductionEngine::Rnnoise | NoiseReductionEngine::FfmpegFft => {
            let model_path = if options.engine == NoiseReductionEngine::Rnnoise {
                Some(discover_rnnoise_model_path(resource_dir).ok_or_else(|| {
                    EngineError::NotFound(
                        "Bundled RNNoise neural model (bd.rnnn) was not found.".into(),
                    )
                })?)
            } else {
                None
            };
            let chain = build_ffmpeg_denoise_filter_chain(options, model_path.as_deref(), source_sr)?;
            vec![
                "-loglevel".to_string(),
                "error".to_string(),
                "-i".to_string(),
                source_path.to_string_lossy().into_owned(),
                "-vn".to_string(),
                "-map".to_string(),
                "0:a:0".to_string(),
                "-af".to_string(),
                chain,
                "-c:a".to_string(),
                "pcm_s16le".to_string(),
                "-f".to_string(),
                "wav".to_string(),
                "-y".to_string(),
                staging_path.to_string_lossy().into_owned(),
            ]
        }
    };

    let (base_pct, span_pct) = if options.engine == NoiseReductionEngine::Deepfilternet {
        (80.0, 18.0)
    } else {
        (5.0, 93.0)
    };

    if let Err(err) = run_ffmpeg_job(
        &binaries.ffmpeg,
        job_id,
        ProgressStage::Denoising,
        &final_args,
        temp_guard.path(),
        Some(&staging_path),
        total_ms,
        registry,
        |mut ev| {
            if ev.stage == ProgressStage::Denoising {
                ev.percent = (base_pct + (ev.percent / 100.0) * span_pct).clamp(base_pct, 98.0);
                ev.message = Some("Rendering denoised preview WAV...".into());
            }
            on_progress(ev);
        },
    )
    .await
    {
        let _ = tokio::fs::remove_file(&staging_path).await;
        return Err(err);
    }

    finalize_staged_file(&staging_path, output_path).await?;
    let verified = run_ffprobe(&binaries.ffprobe, output_path).await?;
    let verified_audio = verified.audio.ok_or_else(|| {
        EngineError::ExportVerificationFailed(
            "Cleaned preview file contains no readable audio stream.".into(),
        )
    })?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: verified.duration_ms.max(total_ms),
        total_ms: verified.duration_ms.max(total_ms),
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: Some(verified.file_size_bytes),
        message: Some("Clean audio preview ready for A/B comparison.".into()),
    });

    Ok(AudioDenoisePreviewResult {
        output_path: output_path.to_string_lossy().into_owned(),
        engine_used: options.engine,
        sample_rate: verified_audio.sample_rate,
        channels: verified_audio.channels,
        duration_ms: verified.duration_ms,
        warnings,
    })
}

/// Exports a clean standalone audio or video file with denoised audio, keeping original source untouched.
pub async fn run_export_denoised_media<F>(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    job_id: &str,
    source_path: &Path,
    output_path: &Path,
    options: &AudioDenoiseOptions,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<ExportVerificationResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    validate_denoise_options(options)?;
    let target = resolve_clean_export_target(output_path)?;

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
        message: Some("Inspecting source media streams for clean export...".into()),
    });

    let probe = run_ffprobe(&binaries.ffprobe, source_path).await?;
    let audio_meta = probe.audio.ok_or_else(|| {
        EngineError::UnsupportedFormat("Source file has no audio stream to denoise.".into())
    })?;
    let total_ms = probe.duration_ms.max(1);
    let source_sr = audio_meta.sample_rate.max(8_000);

    let temp_guard = JobTempDir::create(job_id)?;
    let (ext_label, expect_audio_only) = match &target {
        CleanExportTarget::Audio { ext, .. } => (ext.as_str(), true),
        CleanExportTarget::Video { ext, .. } => {
            if probe.video.is_none() {
                return Err(EngineError::UnsupportedFormat(
                    "Cannot export a video file with clean audio when the source has no video track; choose an audio format such as WAV, MP3, FLAC, or M4A.".into(),
                ));
            }
            (ext.as_str(), false)
        }
    };

    let staging_path = make_staging_export_path(output_path, job_id, ext_label);

    let (audio_input_path, audio_filter_chain, is_dfn) =
        if options.engine == NoiseReductionEngine::Deepfilternet {
            let cleaned_wav = prepare_deepfilternet_cleaned_wav(
                binaries,
                resource_dir,
                job_id,
                source_path,
                options,
                total_ms,
                temp_guard.path(),
                registry,
                &mut on_progress,
            )
            .await?;

            let post_chain = post_denoise_chain_after_48k(options, source_sr);
            (Some(cleaned_wav), post_chain, true)
        } else {
            let model_path = if options.engine == NoiseReductionEngine::Rnnoise {
                Some(discover_rnnoise_model_path(resource_dir).ok_or_else(|| {
                    EngineError::NotFound(
                        "Bundled RNNoise neural model (bd.rnnn) was not found.".into(),
                    )
                })?)
            } else {
                None
            };
            let chain =
                build_ffmpeg_denoise_filter_chain(options, model_path.as_deref(), source_sr)?;
            (None, chain, false)
        };

    let mut args = vec!["-loglevel".to_string(), "error".to_string()];
    let encoder_used: String;

    match &target {
        CleanExportTarget::Audio { spec, .. } => {
            let src_audio = audio_input_path.as_deref().unwrap_or(source_path);
            args.extend([
                "-i".into(),
                src_audio.to_string_lossy().into_owned(),
                "-vn".into(),
                "-map".into(),
                "0:a:0".into(),
                "-af".into(),
                audio_filter_chain,
                "-c:a".into(),
                spec.codec.into(),
            ]);
            if spec.supports_bitrate {
                args.extend(["-b:a".into(), "192k".into()]);
            }
            if spec.faststart {
                args.extend(["-movflags".into(), "+faststart".into()]);
            }
            args.extend(["-f".into(), spec.muxer.into()]);
            encoder_used = spec.codec.into();
        }
        CleanExportTarget::Video {
            ext,
            muxer,
            audio_codec,
            faststart,
        } => {
            let src_video_codec = probe
                .video
                .as_ref()
                .map(|v| v.codec.as_str())
                .unwrap_or("h264");
            let v_codec = choose_video_codec_for_container(src_video_codec, ext);
            encoder_used = format!("{v_codec}+{audio_codec}");

            args.extend(["-i".into(), source_path.to_string_lossy().into_owned()]);
            if let Some(clean_wav) = audio_input_path.as_deref() {
                args.extend(["-i".into(), clean_wav.to_string_lossy().into_owned()]);
                args.extend(["-map".into(), "0:v:0".into(), "-map".into(), "1:a:0".into()]);
            } else {
                args.extend(["-map".into(), "0:v:0".into(), "-map".into(), "0:a:0".into()]);
            }

            args.extend(["-c:v".into(), v_codec.into()]);
            if v_codec != "copy" {
                args.extend(["-pix_fmt".into(), "yuv420p".into(), "-crf".into(), "18".into()]);
            }
            args.extend([
                "-af".into(),
                audio_filter_chain,
                "-c:a".into(),
                (*audio_codec).into(),
                "-b:a".into(),
                "192k".into(),
            ]);
            if *faststart {
                args.extend(["-movflags".into(), "+faststart".into()]);
            }
            args.extend(["-f".into(), (*muxer).into()]);
        }
    }

    args.extend([
        "-y".into(),
        staging_path.to_string_lossy().into_owned(),
    ]);

    let (base_pct, span_pct) = if is_dfn { (80.0, 17.0) } else { (4.0, 93.0) };
    if let Err(err) = run_ffmpeg_job(
        &binaries.ffmpeg,
        job_id,
        ProgressStage::Denoising,
        &args,
        temp_guard.path(),
        Some(&staging_path),
        total_ms,
        registry,
        |mut ev| {
            if ev.stage == ProgressStage::Denoising {
                ev.percent = (base_pct + (ev.percent / 100.0) * span_pct).clamp(base_pct, 97.0);
                ev.message = Some("Encoding clean audio export...".into());
            }
            on_progress(ev);
        },
    )
    .await
    {
        let _ = tokio::fs::remove_file(&staging_path).await;
        return Err(err);
    }

    finalize_staged_file(&staging_path, output_path).await?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Verifying,
        percent: 98.5,
        processed_ms: total_ms,
        total_ms,
        eta_seconds: None,
        fps: None,
        speed: None,
        output_bytes: None,
        message: Some("Verifying clean exported file with FFprobe...".into()),
    });

    let verification = verify_exported_file(
        binaries,
        output_path,
        Some(expect_audio_only),
        Some(encoder_used),
        false,
        Some(total_ms),
    )
    .await?;

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: total_ms,
        total_ms,
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: Some(verification.file_size_bytes),
        message: Some("Clean audio export verified and ready.".into()),
    });

    Ok(verification)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::configure_hidden_command;
    use crate::ffmpeg::discovery::discover_binaries;
    use std::sync::Arc;
    use tokio::process::Command;

    #[test]
    fn builds_rnnoise_and_fft_chains_with_anti_clipping_limiter() {
        let model_path = discover_rnnoise_model_path(None).expect("bundled bd.rnnn should exist");
        let opts = AudioDenoiseOptions {
            engine: NoiseReductionEngine::Rnnoise,
            strength_percent: 80,
            reduce_wind_noise: true,
            normalize_volume: true,
            gain_db: 3.5,
            preserve_sample_rate: true,
        };
        let chain = build_ffmpeg_denoise_filter_chain(&opts, Some(&model_path), 44_100)
            .expect("rnnoise chain");
        assert!(chain.contains("highpass=f=85"));
        assert!(chain.contains("aresample=48000"));
        assert!(chain.contains("arnndn=m='"));
        assert!(chain.contains("bd.rnnn':mix=0.80"));
        assert!(chain.contains("loudnorm=I=-16:LRA=11:TP=-1.5,aresample=44100"));
        assert!(chain.ends_with("alimiter=limit=0.95:attack=5:release=50"));

        let missing_path = PathBuf::from(r"C:\nonexistent\bd.rnnn");
        assert!(build_ffmpeg_denoise_filter_chain(&opts, Some(&missing_path), 48_000).is_err());

        let fft_opts = AudioDenoiseOptions {
            engine: NoiseReductionEngine::FfmpegFft,
            strength_percent: 50,
            reduce_wind_noise: false,
            normalize_volume: false,
            gain_db: 0.0,
            preserve_sample_rate: true,
        };
        let fft_chain =
            build_ffmpeg_denoise_filter_chain(&fft_opts, None, 48_000).expect("fft chain");
        assert!(!fft_chain.contains("highpass"));
        assert!(fft_chain.contains("afftdn=nr=23.0:nf=-42.5:tn=1"));
        assert!(fft_chain.ends_with("alimiter=limit=0.95:attack=5:release=50"));
    }

    #[test]
    fn serializes_engine_names_in_kebab_case() {
        assert_eq!(
            serde_json::to_string(&NoiseReductionEngine::Rnnoise).unwrap(),
            "\"rnnoise\""
        );
        assert_eq!(
            serde_json::to_string(&NoiseReductionEngine::FfmpegFft).unwrap(),
            "\"ffmpeg-fft\""
        );
        assert_eq!(
            serde_json::to_string(&NoiseReductionEngine::Deepfilternet).unwrap(),
            "\"deepfilternet\""
        );
    }

    #[tokio::test]
    async fn denoises_preview_wav_and_exports_clean_video_and_audio_preserving_source() {
        let binaries = discover_binaries(None).expect("ffmpeg on PATH");
        let work_dir =
            std::env::temp_dir().join(format!("vf_audio_denoise_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work_dir).expect("create test work dir");

        let source_clip = work_dir.join("noisy_input.mp4");
        let mut cmd = Command::new(&binaries.ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=640x360:d=1.2",
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.45*sin(2*PI*440*t)+0.08*(random(0)-0.5):s=48000:d=1.2",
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
        assert!(cmd.status().await.expect("create synthetic noisy video").success());

        let original_bytes = std::fs::read(&source_clip).expect("read original bytes");
        let registry = Arc::new(JobRegistry::default());

        // 1. RNNoise clean WAV preview (for A/B comparison)
        let preview_wav = work_dir.join("preview_clean_rnnoise.wav");
        let rnnoise_opts = AudioDenoiseOptions {
            engine: NoiseReductionEngine::Rnnoise,
            strength_percent: 85,
            reduce_wind_noise: true,
            normalize_volume: true,
            gain_db: 1.5,
            preserve_sample_rate: true,
        };
        let preview_res = run_denoise_audio_preview(
            &binaries,
            None,
            "job_denoise_preview_1",
            &source_clip,
            &preview_wav,
            &rnnoise_opts,
            &registry,
            |_| {},
        )
        .await
        .expect("rnnoise preview should succeed");
        assert!(preview_wav.is_file());
        assert_eq!(preview_res.engine_used, NoiseReductionEngine::Rnnoise);
        assert_eq!(preview_res.sample_rate, 48_000);
        assert!(preview_res.duration_ms >= 900);

        // 2. Export clean video MP4 (lossless video copy + FFT denoised AAC audio)
        let clean_mp4 = work_dir.join("clean_export.mp4");
        let fft_opts = AudioDenoiseOptions {
            engine: NoiseReductionEngine::FfmpegFft,
            strength_percent: 70,
            reduce_wind_noise: true,
            normalize_volume: false,
            gain_db: 0.0,
            preserve_sample_rate: true,
        };
        let export_video = run_export_denoised_media(
            &binaries,
            None,
            "job_denoise_export_mp4",
            &source_clip,
            &clean_mp4,
            &fft_opts,
            &registry,
            |_| {},
        )
        .await
        .expect("clean mp4 export should verify");
        assert!(export_video.verified);
        assert!(clean_mp4.is_file());

        // 3. Export standalone clean WAV
        let clean_wav = work_dir.join("clean_export.wav");
        let export_audio = run_export_denoised_media(
            &binaries,
            None,
            "job_denoise_export_wav",
            &source_clip,
            &clean_wav,
            &rnnoise_opts,
            &registry,
            |_| {},
        )
        .await
        .expect("clean wav export should verify");
        assert!(export_audio.verified);
        assert!(clean_wav.is_file());

        // Verify original file remained byte-for-byte untouched
        let after_bytes = std::fs::read(&source_clip).expect("read source bytes after jobs");
        assert_eq!(original_bytes, after_bytes);

        let _ = std::fs::remove_dir_all(&work_dir);
    }
}
