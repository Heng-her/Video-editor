use std::path::Path;
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;
use crate::ffmpeg::discovery::{discover_fonts_dir, BinaryPaths};
use crate::ffmpeg::probe::run_ffprobe;
use crate::ffmpeg::runner::{JobTempDir, ProgressStage, JobProgressEvent, JobRegistry, run_ffmpeg_job};
use crate::security::paths::strip_verbatim_prefix;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum KhmerTextAlignment {
    Top,
    Center,
    Bottom,
}

impl KhmerTextAlignment {
    fn ass_code(self) -> u8 {
        match self {
            Self::Top => 8,
            Self::Center => 5,
            Self::Bottom => 2,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCuePayload {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub translated_text: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SubtitleDisplayModePayload {
    #[default]
    Source,
    Translated,
    Bilingual,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KhmerPrototypeRequest {
    pub text: String,
    pub font_size: u32,
    pub bold: bool,
    pub text_color_hex: String,
    pub box_background: bool,
    pub alignment: KhmerTextAlignment,
    pub margin_v: u32,
    pub fade_in_ms: u32,
    pub fade_out_ms: u32,
    pub width: u32,
    pub height: u32,
    pub output_path: String,
    pub duration_ms: Option<u64>,
    pub capture_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KhmerPrototypeResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub file_size_bytes: u64,
    pub font_dir_used: String,
    pub ass_script: String,
}

/// Converts CSS `#RRGGBB` hex string into ASS `&HAABBGGRR` color syntax.
pub fn css_hex_to_ass_color(hex: &str, alpha: u8) -> Result<String, EngineError> {
    let trimmed = hex.trim();
    let raw = trimmed.strip_prefix('#').ok_or_else(|| {
        EngineError::Validation("Color hex must start with '#' (expected #RRGGBB).".into())
    })?;

    if raw.len() != 6 || !raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(EngineError::Validation(format!(
            "Invalid color hex '{trimmed}'; expected 6 hex digits (#RRGGBB)."
        )));
    }

    let r = &raw[0..2];
    let g = &raw[2..4];
    let b = &raw[4..6];
    Ok(format!("&H{:02X}{}{}{}", alpha, b, g, r).to_uppercase())
}

/// Escapes user text for ASS Dialogue payloads while preserving Unicode Khmer combining marks.
pub fn escape_ass_dialogue_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut escaped = String::with_capacity(normalized.len());
    for ch in normalized.chars() {
        match ch {
            '\n' => escaped.push_str(r"\N"),
            '{' => escaped.push_str(r"\{"),
            '}' => escaped.push_str(r"\}"),
            '\\' => escaped.push('/'),
            other => escaped.push(other),
        }
    }
    escaped
}

fn format_ass_time(ms: u64) -> String {
    let total_cs = ms / 10;
    let cs = total_cs % 100;
    let total_secs = total_cs / 100;
    let secs = total_secs % 60;
    let mins = (total_secs / 60) % 60;
    let hours = total_secs / 3600;
    format!("{hours}:{mins:02}:{secs:02}.{cs:02}")
}

/// Generates a UTF-8 timed ASS subtitle script for burning subtitles with `Noto Sans Khmer` + `libass`.
pub fn build_timed_khmer_ass_script(
    cues: &[SubtitleCuePayload],
    display_mode: SubtitleDisplayModePayload,
    width: u32,
    height: u32,
    trim_in_ms: Option<u64>,
    trim_duration_ms: Option<u64>,
) -> Result<String, EngineError> {
    let clamped_w = width.clamp(320, 4096);
    let clamped_h = height.clamp(180, 4096);
    let font_size = ((clamped_h as f64) * 0.048).round().clamp(22.0, 92.0) as u32;
    let margin_v = ((clamped_h as f64) * 0.06).round().clamp(24.0, 140.0) as u32;

    let trim_start = trim_in_ms.unwrap_or(0);
    let trim_end = trim_duration_ms.map(|dur| trim_start.saturating_add(dur));

    let mut dialogue_lines = Vec::new();
    for cue in cues {
        if cue.end_ms <= cue.start_ms || cue.end_ms <= trim_start {
            continue;
        }
        if let Some(end_cap) = trim_end {
            if cue.start_ms >= end_cap {
                continue;
            }
        }

        let adj_start = cue.start_ms.saturating_sub(trim_start);
        let clamped_end_abs = match trim_end {
            Some(end_cap) => cue.end_ms.min(end_cap),
            None => cue.end_ms,
        };
        let adj_end = clamped_end_abs.saturating_sub(trim_start).max(adj_start + 150);

        let src_text = cue.text.trim();
        let tr_text = cue.translated_text.as_deref().map(str::trim).unwrap_or("");

        let resolved_text = match display_mode {
            SubtitleDisplayModePayload::Source => src_text.to_string(),
            SubtitleDisplayModePayload::Translated => {
                if tr_text.is_empty() {
                    src_text.to_string()
                } else {
                    tr_text.to_string()
                }
            }
            SubtitleDisplayModePayload::Bilingual => {
                if !tr_text.is_empty() && !src_text.is_empty() && tr_text != src_text {
                    format!("{src_text}\n{tr_text}")
                } else if !src_text.is_empty() {
                    src_text.to_string()
                } else {
                    tr_text.to_string()
                }
            }
        };

        if resolved_text.trim().is_empty() {
            continue;
        }

        let start_str = format_ass_time(adj_start);
        let end_str = format_ass_time(adj_end);
        let escaped = escape_ass_dialogue_text(&resolved_text);
        dialogue_lines.push(format!(
            "Dialogue: 0,{start_str},{end_str},KhmerDefault,,0,0,0,,{escaped}"
        ));
    }

    if dialogue_lines.is_empty() {
        return Err(EngineError::Validation(
            "No active subtitle cues remain within the exported video range.".into(),
        ));
    }

    Ok(format!(
        "\u{FEFF}[Script Info]\n\
Title: VideoForge AI Subtitles\n\
ScriptType: v4.00+\n\
PlayResX: {clamped_w}\n\
PlayResY: {clamped_h}\n\
WrapStyle: 0\n\
ScaledBorderAndShadow: yes\n\
\n\
[V4+ Styles]\n\
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
Style: KhmerDefault,Noto Sans Khmer,{font_size},&H00FFFFFF,&H000000FF,&H0009090B,&H9909090B,0,0,0,0,100,100,0,0,3,6,0,2,48,48,{margin_v},1\n\
\n\
[Events]\n\
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
{}\n",
        dialogue_lines.join("\n")
    ))
}

/// Generates a UTF-8 ASS script configured for `Noto Sans Khmer` + `libass` shaping.
pub fn build_khmer_ass_script(req: &KhmerPrototypeRequest) -> Result<String, EngineError> {
    if req.text.trim().is_empty() {
        return Err(EngineError::Validation(
            "Khmer prototype text must not be empty.".into(),
        ));
    }

    let width = req.width.clamp(320, 1920);
    let height = req.height.clamp(180, 1080);
    let font_size = req.font_size.clamp(16, 160);
    let margin_v = req.margin_v.clamp(0, height / 2);
    let duration_ms = req.duration_ms.unwrap_or(4000).clamp(500, 30_000);
    let fade_in = req.fade_in_ms.min(duration_ms as u32);
    let fade_out = req.fade_out_ms.min(duration_ms as u32);

    let primary_colour = css_hex_to_ass_color(&req.text_color_hex, 0x00)?;
    let (border_style, outline, shadow, back_colour) = if req.box_background {
        (3u8, 7u32, 0u32, "&H9909090B")
    } else {
        (1u8, 3u32, 2u32, "&H80000000")
    };
    let bold_flag = if req.bold { -1 } else { 0 };
    let alignment = req.alignment.ass_code();

    let escaped_text = escape_ass_dialogue_text(&req.text);
    let fade_tag = if fade_in > 0 || fade_out > 0 {
        format!(r"{{\fad({fade_in},{fade_out})}}")
    } else {
        String::new()
    };

    let end_time = format_ass_time(duration_ms);

    Ok(format!(
        "\u{FEFF}[Script Info]\n\
Title: VideoForge AI Khmer Typography Prototype\n\
ScriptType: v4.00+\n\
PlayResX: {width}\n\
PlayResY: {height}\n\
WrapStyle: 0\n\
ScaledBorderAndShadow: yes\n\
\n\
[V4+ Styles]\n\
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
Style: KhmerDefault,Noto Sans Khmer,{font_size},{primary_colour},&H000000FF,&H0009090B,{back_colour},{bold_flag},0,0,0,100,100,0,0,{border_style},{outline},{shadow},{alignment},48,48,{margin_v},1\n\
\n\
[Events]\n\
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
Dialogue: 0,0:00:00.00,{end_time},KhmerDefault,,0,0,0,,{fade_tag}{escaped_text}\n"
    ))
}

/// Formats a filesystem path safely for single-quoted FFmpeg `ass` filter options on all OSes.
pub fn escape_ffmpeg_filter_path(path: &Path) -> String {
    let clean = strip_verbatim_prefix(path);
    let forward = clean.to_string_lossy().replace('\\', "/");
    let mut escaped = String::with_capacity(forward.len() + 8);
    for ch in forward.chars() {
        match ch {
            ':' => escaped.push_str(r"\:"),
            '\'' => escaped.push_str(r"'\''"),
            other => escaped.push(other),
        }
    }
    escaped
}

pub fn build_libass_video_filter(ass_path: &Path, fonts_dir: &Path) -> String {
    let ass_escaped = escape_ffmpeg_filter_path(ass_path);
    let fonts_escaped = escape_ffmpeg_filter_path(fonts_dir);
    format!("ass=filename='{ass_escaped}':fontsdir='{fonts_escaped}'")
}

/// Renders a single PNG frame showing `Noto Sans Khmer` rendered by FFmpeg's `libass` filter.
pub async fn render_khmer_prototype_frame(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    req: &KhmerPrototypeRequest,
    output_path: &Path,
) -> Result<KhmerPrototypeResult, EngineError> {
    let fonts_dir = discover_fonts_dir(resource_dir).ok_or_else(|| {
        EngineError::NotFound(
            "Bundled NotoSansKhmer font directory was not found for libass rendering.".into(),
        )
    })?;

    let ass_script = build_khmer_ass_script(req)?;
    let width = req.width.clamp(320, 1920) & !1;
    let height = req.height.clamp(180, 1080) & !1;
    let duration_ms = req.duration_ms.unwrap_or(4000).clamp(500, 30_000);
    let capture_ms = req
        .capture_at_ms
        .unwrap_or_else(|| duration_ms / 2)
        .min(duration_ms.saturating_sub(100));

    let temp_dir = JobTempDir::create("khmer_frame")?;
    let ass_file = temp_dir.path().join("prototype.ass");
    tokio::fs::write(&ass_file, ass_script.as_bytes())
        .await
        .map_err(|e| EngineError::Storage(format!("Failed to write temporary ASS script: {e}")))?;

    let vf = build_libass_video_filter(&ass_file, &fonts_dir);
    let input_src = format!(
        "color=c=#111827:s={}x{}:d={:.3}:r=30",
        width,
        height,
        (duration_ms as f64) / 1000.0
    );
    let seek_arg = format!("{:.3}", (capture_ms as f64) / 1000.0);

    let mut cmd = Command::new(&binaries.ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &input_src,
        "-ss",
        &seek_arg,
        "-vf",
        &vf,
        "-frames:v",
        "1",
        "-update",
        "1",
        "-y",
    ])
    .arg(output_path)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    configure_hidden_command(&mut cmd);

    let output = cmd.output().await.map_err(|e| {
        EngineError::FfmpegExecutionFailed(format!("Failed to spawn Khmer prototype FFmpeg: {e}"))
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(EngineError::FfmpegExecutionFailed(if stderr.is_empty() {
            format!("Khmer prototype FFmpeg exited with status {}", output.status)
        } else {
            stderr
        }));
    }

    let meta = tokio::fs::metadata(output_path).await.map_err(|e| {
        EngineError::ExportVerificationFailed(format!(
            "Khmer prototype frame was not created at '{}': {e}",
            output_path.display()
        ))
    })?;

    if meta.len() == 0 {
        return Err(EngineError::ExportVerificationFailed(
            "Khmer prototype PNG output is 0 bytes.".into(),
        ));
    }

    Ok(KhmerPrototypeResult {
        output_path: strip_verbatim_prefix(output_path).to_string_lossy().into_owned(),
        width,
        height,
        file_size_bytes: meta.len(),
        font_dir_used: strip_verbatim_prefix(&fonts_dir).to_string_lossy().into_owned(),
        ass_script,
    })
}

/// Renders a short H.264 MP4 test clip burning in the Khmer ASS text via `libass`.
pub async fn export_khmer_prototype_clip<F>(
    binaries: &BinaryPaths,
    resource_dir: Option<&Path>,
    job_id: &str,
    req: &KhmerPrototypeRequest,
    output_path: &Path,
    registry: &JobRegistry,
    mut on_progress: F,
) -> Result<KhmerPrototypeResult, EngineError>
where
    F: FnMut(JobProgressEvent) + Send,
{
    let fonts_dir = discover_fonts_dir(resource_dir).ok_or_else(|| {
        EngineError::NotFound(
            "Bundled NotoSansKhmer font directory was not found for libass export.".into(),
        )
    })?;

    let ass_script = build_khmer_ass_script(req)?;
    let width = req.width.clamp(320, 1920) & !1;
    let height = req.height.clamp(180, 1080) & !1;
    let duration_ms = req.duration_ms.unwrap_or(4000).clamp(500, 30_000);

    let temp_dir = JobTempDir::create(job_id)?;
    let ass_file = temp_dir.path().join("prototype_clip.ass");
    tokio::fs::write(&ass_file, ass_script.as_bytes())
        .await
        .map_err(|e| EngineError::Storage(format!("Failed to write temporary ASS script: {e}")))?;

    let part_path = output_path.with_extension(format!("{job_id}.part.mp4"));
    let vf = build_libass_video_filter(&ass_file, &fonts_dir);
    let input_src = format!(
        "color=c=#111827:s={}x{}:d={:.3}:r=30",
        width,
        height,
        (duration_ms as f64) / 1000.0
    );

    let args = vec![
        "-loglevel".to_string(),
        "error".to_string(),
        "-f".to_string(),
        "lavfi".to_string(),
        "-i".to_string(),
        input_src,
        "-vf".to_string(),
        vf,
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "fast".to_string(),
        "-crf".to_string(),
        "18".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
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
        ProgressStage::Rendering,
        &args,
        temp_dir.path(),
        Some(&part_path),
        duration_ms,
        registry,
        |ev| on_progress(ev),
    )
    .await;

    if let Err(err) = run_res {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(err);
    }

    if let Err(err) = tokio::fs::rename(&part_path, output_path).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(EngineError::Storage(format!(
            "Failed to finalize Khmer prototype MP4 '{}': {err}",
            output_path.display()
        )));
    }

    let verified = run_ffprobe(&binaries.ffprobe, output_path).await?;
    if verified.video.is_none() || verified.file_size_bytes == 0 {
        return Err(EngineError::ExportVerificationFailed(
            "Khmer prototype MP4 lacks a valid video stream.".into(),
        ));
    }

    on_progress(JobProgressEvent {
        job_id: job_id.to_string(),
        stage: ProgressStage::Completed,
        percent: 100.0,
        processed_ms: duration_ms,
        total_ms: duration_ms,
        eta_seconds: Some(0.0),
        fps: None,
        speed: None,
        output_bytes: Some(verified.file_size_bytes),
        message: Some("Khmer prototype clip verified.".into()),
    });

    Ok(KhmerPrototypeResult {
        output_path: strip_verbatim_prefix(output_path).to_string_lossy().into_owned(),
        width,
        height,
        file_size_bytes: verified.file_size_bytes,
        font_dir_used: strip_verbatim_prefix(&fonts_dir).to_string_lossy().into_owned(),
        ass_script,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::discovery::discover_binaries;
    use std::sync::Arc;

    fn sample_khmer_request(out: &Path) -> KhmerPrototypeRequest {
        KhmerPrototypeRequest {
            text: "ស្វាគមន៍មកកាន់ VideoForge AI\nការសាកល្បងជើងព្យញ្ជនៈ ស្ថានភាព ប្រវត្តិសាស្ត្រ និងស្រៈផ្សំ ២០២៦".into(),
            font_size: 48,
            bold: false,
            text_color_hex: "#FACC15".into(),
            box_background: true,
            alignment: KhmerTextAlignment::Center,
            margin_v: 40,
            fade_in_ms: 300,
            fade_out_ms: 300,
            width: 1280,
            height: 720,
            output_path: out.to_string_lossy().into_owned(),
            duration_ms: Some(1500),
            capture_at_ms: Some(750),
        }
    }

    #[test]
    fn converts_css_hex_to_ass_color_and_escapes_khmer_text() {
        assert_eq!(css_hex_to_ass_color("#FF8800", 0x00).unwrap(), "&H000088FF");
        assert!(css_hex_to_ass_color("invalid", 0).is_err());

        let escaped = escape_ass_dialogue_text("សួស្តី {Khmer}\nVideoForge");
        assert_eq!(escaped, r"សួស្តី \{Khmer\}\NVideoForge");

        let ass = build_khmer_ass_script(&sample_khmer_request(Path::new("out.png")))
            .expect("build valid ass");
        assert!(ass.contains("Fontname, Fontsize"));
        assert!(ass.contains("Noto Sans Khmer,48,&H0015CCFA"));
        assert!(ass.contains(r"{\fad(300,300)}"));
    }

    #[tokio::test]
    async fn renders_real_khmer_png_frame_and_mp4_clip_with_libass_and_noto_sans_khmer() {
        let binaries = discover_binaries(None).expect("ffmpeg on PATH");
        let work_dir =
            std::env::temp_dir().join(format!("vf_khmer_ass_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work_dir).expect("create test work dir");

        let png_out = work_dir.join("khmer_frame.png");
        let png_req = sample_khmer_request(&png_out);
        let png_res = render_khmer_prototype_frame(&binaries, None, &png_req, &png_out)
            .await
            .expect("FFmpeg libass Khmer PNG frame should succeed");

        assert_eq!(png_res.width, 1280);
        assert_eq!(png_res.height, 720);
        assert!(png_res.file_size_bytes > 1000, "PNG should contain rendered pixels");
        assert!(png_out.is_file());

        let mp4_out = work_dir.join("khmer_clip.mp4");
        let mp4_req = sample_khmer_request(&mp4_out);
        let registry = Arc::new(JobRegistry::default());
        let mut stages = Vec::new();
        let mp4_res = export_khmer_prototype_clip(
            &binaries,
            None,
            "khmer_clip_test_1",
            &mp4_req,
            &mp4_out,
            &registry,
            |ev| stages.push(ev.stage),
        )
        .await
        .expect("FFmpeg libass Khmer MP4 clip should succeed");

        assert!(mp4_res.file_size_bytes > 1000);
        assert!(mp4_out.is_file());
        assert_eq!(stages.last(), Some(&ProgressStage::Completed));

        let timed_cues = vec![
            SubtitleCuePayload {
                id: "cue_1".into(),
                start_ms: 0,
                end_ms: 1200,
                text: "សួស្តីអ្នកទាំងអស់គ្នា".into(),
                translated_text: Some("Hello everyone".into()),
            },
            SubtitleCuePayload {
                id: "cue_2".into(),
                start_ms: 1500,
                end_ms: 3000,
                text: "VideoForge AI".into(),
                translated_text: Some("កម្មវិធីកាត់តវីដេអូ".into()),
            },
        ];
        let timed_ass = build_timed_khmer_ass_script(
            &timed_cues,
            SubtitleDisplayModePayload::Bilingual,
            1920,
            1080,
            Some(500),
            Some(2000),
        )
        .expect("timed ASS builds cleanly");
        assert!(timed_ass.contains("Noto Sans Khmer"));
        assert!(timed_ass.contains(r"សួស្តីអ្នកទាំងអស់គ្នា\NHello everyone"));
        assert!(timed_ass.contains("0:00:00.00,0:00:00.70"));
        assert!(timed_ass.contains("0:00:01.00,0:00:02.00"));

        std::fs::remove_dir_all(&work_dir).ok();
    }
}
