use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde::Serialize;
use tokio::process::Command;

use crate::error::EngineError;
use crate::ffmpeg::configure_hidden_command;

const CANDIDATE_SOFTWARE_ENCODERS: &[&str] = &["libx264", "libx265", "libvpx", "libvpx-vp9"];
const CANDIDATE_HARDWARE_ENCODERS: &[&str] = &[
    "h264_nvenc",
    "hevc_nvenc",
    "h264_videotoolbox",
    "h264_vaapi",
    "h264_qsv",
    "h264_amf",
];

#[derive(Debug, Clone)]
pub struct BinaryPaths {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FFmpegCapabilities {
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_version: Option<String>,
    pub available_video_encoders: Vec<String>,
    pub has_libass: bool,
    pub has_khmer_font_support: bool,
    pub has_rnnoise_model: bool,
    pub issues: Vec<String>,
}

#[derive(Debug, Default)]
pub struct CapabilitiesState {
    cached: Mutex<Option<FFmpegCapabilities>>,
}

impl CapabilitiesState {
    pub fn get_cached(&self) -> Option<FFmpegCapabilities> {
        self.cached.lock().ok().and_then(|guard| guard.clone())
    }

    pub fn set_cached(&self, caps: FFmpegCapabilities) {
        if let Ok(mut guard) = self.cached.lock() {
            *guard = Some(caps);
        }
    }
}

/// Discovers FFmpeg and FFprobe binaries across bundled resources, exe-adjacent `bin/`, and `PATH`.
pub fn discover_binaries(resource_dir: Option<&Path>) -> Result<BinaryPaths, EngineError> {
    let ffmpeg = find_binary("ffmpeg", resource_dir).ok_or_else(|| {
        EngineError::FfmpegNotAvailable(
            "FFmpeg executable was not found in bundled resources or system PATH.".into(),
        )
    })?;
    let ffprobe = find_binary("ffprobe", resource_dir).ok_or_else(|| {
        EngineError::FfmpegNotAvailable(
            "FFprobe executable was not found in bundled resources or system PATH.".into(),
        )
    })?;

    Ok(BinaryPaths { ffmpeg, ffprobe })
}

/// Locates the bundled `fonts/` directory containing `NotoSansKhmer-Regular.ttf`.
pub fn discover_fonts_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push(res.join("fonts"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../resources/fonts"));

    candidates
        .into_iter()
        .find(|dir| dir.join("NotoSansKhmer-Regular.ttf").is_file())
}

/// Locates the bundled `models/bd.rnnn` RNNoise weight file for FFmpeg `arnndn`.
pub fn discover_rnnoise_model_path(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push(res.join("models").join("bd.rnnn"));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../resources/models/bd.rnnn"),
    );

    candidates.into_iter().find(|path| path.is_file())
}

/// Probes available binaries, encoders (with 1-frame hardware verification), `libass`, and Khmer font readiness.
pub async fn probe_capabilities(
    resource_dir: Option<&Path>,
) -> FFmpegCapabilities {
    let mut issues = Vec::new();
    let ffmpeg_bin = find_binary("ffmpeg", resource_dir);
    let ffprobe_bin = find_binary("ffprobe", resource_dir);

    let ffmpeg_available = ffmpeg_bin.is_some();
    let ffprobe_available = ffprobe_bin.is_some();

    if !ffmpeg_available {
        issues.push("FFmpeg executable not found.".into());
    }
    if !ffprobe_available {
        issues.push("FFprobe executable not found.".into());
    }

    let fonts_dir = discover_fonts_dir(resource_dir);
    let has_khmer_fonts = fonts_dir.is_some();
    if !has_khmer_fonts {
        issues.push("Bundled NotoSansKhmer-Regular.ttf font was not found.".into());
    }

    let has_rnnoise_model = discover_rnnoise_model_path(resource_dir).is_some();
    if !has_rnnoise_model {
        issues.push("Bundled RNNoise neural model (bd.rnnn) was not found.".into());
    }

    let Some(ffmpeg) = ffmpeg_bin else {
        return FFmpegCapabilities {
            ffmpeg_available,
            ffprobe_available,
            ffmpeg_version: None,
            available_video_encoders: Vec::new(),
            has_libass: false,
            has_khmer_font_support: false,
            has_rnnoise_model,
            issues,
        };
    };

    let ffmpeg_version = match run_capture(&ffmpeg, &["-version"]).await {
        Ok(out) => parse_ffmpeg_version(&out),
        Err(e) => {
            issues.push(format!("Failed to inspect FFmpeg version: {e}"));
            None
        }
    };

    let (software_encoders, hardware_candidates) = match run_capture(&ffmpeg, &["-hide_banner", "-encoders"]).await {
        Ok(out) => parse_video_encoders(&out),
        Err(e) => {
            issues.push(format!("Failed to query FFmpeg encoders: {e}"));
            (Vec::new(), Vec::new())
        }
    };

    let mut available_video_encoders = software_encoders;
    for hw_encoder in hardware_candidates {
        if !is_hardware_encoder_for_host(&hw_encoder) {
            continue;
        }
        match smoke_test_encoder(&ffmpeg, &hw_encoder).await {
            Ok(()) => available_video_encoders.push(hw_encoder),
            Err(reason) => issues.push(format!(
                "Optional hardware encoder '{hw_encoder}' unavailable on this system ({reason}); CPU fallback remains active."
            )),
        }
    }

    let has_libass = match run_capture(&ffmpeg, &["-hide_banner", "-filters"]).await {
        Ok(out) => parse_has_libass(&out),
        Err(e) => {
            issues.push(format!("Failed to inspect FFmpeg filters: {e}"));
            false
        }
    };

    if !has_libass {
        issues.push("FFmpeg lacks the 'ass' (libass) filter required for Khmer text burn-in.".into());
    }

    FFmpegCapabilities {
        ffmpeg_available,
        ffprobe_available,
        ffmpeg_version,
        available_video_encoders,
        has_libass,
        has_khmer_font_support: has_libass && has_khmer_fonts,
        has_rnnoise_model,
        issues,
    }
}

fn find_binary(name: &str, resource_dir: Option<&Path>) -> Option<PathBuf> {
    let file_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    if let Some(res) = resource_dir {
        let candidate = res.join("bin").join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("bin").join(&file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

async fn run_capture(binary: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(binary);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_hidden_command(&mut cmd);

    let output = cmd.output().await.map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("exit status {}", output.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

async fn smoke_test_encoder(ffmpeg: &Path, encoder: &str) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x144:d=0.04",
        "-frames:v",
        "1",
        "-c:v",
        encoder,
        "-pix_fmt",
        "yuv420p",
        "-f",
        "null",
        "-",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    configure_hidden_command(&mut cmd);

    let output = cmd.output().await.map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let first_line = stderr.lines().next().unwrap_or("encoder init failed");
        Err(first_line.trim().to_string())
    }
}

/// Extracts FFmpeg version token from `ffmpeg -version` stdout.
pub fn parse_ffmpeg_version(stdout: &str) -> Option<String> {
    let first_line = stdout.lines().next()?.trim();
    let rest = first_line.strip_prefix("ffmpeg version ")?;
    let token = rest.split_whitespace().next()?.trim();
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
    }
}

/// Parses known software and hardware video encoders from `ffmpeg -encoders`.
pub fn parse_video_encoders(stdout: &str) -> (Vec<String>, Vec<String>) {
    let mut software = Vec::new();
    let mut hardware = Vec::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        let mut parts = trimmed.split_whitespace();
        let Some(flags) = parts.next() else {
            continue;
        };
        if !flags.starts_with('V') || flags.len() < 6 {
            continue;
        }
        let Some(name) = parts.next() else {
            continue;
        };

        if CANDIDATE_SOFTWARE_ENCODERS.contains(&name) && !software.iter().any(|e| e == name) {
            software.push(name.to_string());
        } else if CANDIDATE_HARDWARE_ENCODERS.contains(&name) && !hardware.iter().any(|e| e == name)
        {
            hardware.push(name.to_string());
        }
    }

    (software, hardware)
}

/// Filters compiled FFmpeg hardware encoder names to backends applicable on the host OS.
fn is_hardware_encoder_for_host(encoder: &str) -> bool {
    match encoder {
        "h264_vaapi" => cfg!(target_os = "linux"),
        "h264_videotoolbox" => cfg!(target_os = "macos"),
        "h264_amf" => cfg!(target_os = "windows"),
        "h264_nvenc" | "hevc_nvenc" | "h264_qsv" => {
            cfg!(any(target_os = "windows", target_os = "linux"))
        }
        _ => true,
    }
}

/// Checks whether the `ass` (`libass`) filter is available in `ffmpeg -filters`.
pub fn parse_has_libass(stdout: &str) -> bool {
    stdout.lines().any(|line| {
        let parts: Vec<&str> = line.split_whitespace().collect();
        parts.get(1) == Some(&"ass") && parts.get(2) == Some(&"V->V")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_version_encoders_and_libass_output() {
        let ver_out = "ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) 2000-2026\nbuilt with gcc";
        assert_eq!(
            parse_ffmpeg_version(ver_out),
            Some("9.0.2-full_build-www.gyan.dev".to_string())
        );

        let enc_out = "\
 V....D libx264              libx264 H.264 / AVC
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder
 A....D aac                  AAC (Advanced Audio Coding)
";
        let (sw, hw) = parse_video_encoders(enc_out);
        assert_eq!(sw, vec!["libx264".to_string()]);
        assert_eq!(hw, vec!["h264_nvenc".to_string()]);

        let filters_out = "\
 .. ass               V->V       Render ASS subtitles onto input video using the libass library.
 T. drawtext          V->V       Draw text on top of video frames using libfreetype library.
";
        assert!(parse_has_libass(filters_out));
        assert!(!parse_has_libass(" T. drawtext V->V Draw text"));
    }

    #[tokio::test]
    async fn probes_real_local_ffmpeg_and_bundled_khmer_fonts() {
        let caps = probe_capabilities(None).await;
        assert!(caps.ffmpeg_available, "ffmpeg should be on PATH: {:?}", caps.issues);
        assert!(caps.ffprobe_available, "ffprobe should be on PATH: {:?}", caps.issues);
        assert!(
            caps.available_video_encoders.iter().any(|e| e == "libx264"),
            "libx264 must be available: {:?}",
            caps.available_video_encoders
        );
        assert!(caps.has_libass, "libass filter must be enabled");
        assert!(caps.has_khmer_font_support, "NotoSansKhmer font must be detected");
        assert!(caps.has_rnnoise_model, "Bundled RNNoise bd.rnnn model must be detected");
    }
}

