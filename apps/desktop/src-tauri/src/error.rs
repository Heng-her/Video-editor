use serde::Serialize;
use thiserror::Error;

/// Structured error codes mirroring `@videoforge/shared`'s `AppErrorCode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AppErrorCode {
    ValidationError,
    NotFound,
    PermissionDenied,
    PathSecurityError,
    MediaProbeFailed,
    UnsupportedFormat,
    FfmpegNotAvailable,
    FfmpegExecutionFailed,
    AiExecutionFailed,
    JobCancelled,
    ExportVerificationFailed,
    StorageError,
}

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("validation error: {0}")]
    Validation(String),

    #[error("file not found: {0}")]
    NotFound(String),

    #[error("permission denied: {0}")]
    PermissionDenied(String),

    #[error("path security violation: {0}")]
    PathSecurity(String),

    #[error("media probe failed: {0}")]
    MediaProbeFailed(String),

    #[error("unsupported media format: {0}")]
    UnsupportedFormat(String),

    #[error("ffmpeg unavailable: {0}")]
    FfmpegNotAvailable(String),

    #[error("ffmpeg execution failed: {0}")]
    FfmpegExecutionFailed(String),

    #[error("ai execution failed: {0}")]
    AiExecutionFailed(String),

    #[error("job cancelled: {0}")]
    JobCancelled(String),

    #[error("export verification failed: {0}")]
    ExportVerificationFailed(String),

    #[error("storage error: {0}")]
    Storage(String),
}

/// Serialized IPC error payload matching `@videoforge/shared`'s `AppError`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorPayload {
    pub code: AppErrorCode,
    pub message: String,
    pub user_message: String,
    pub recoverable: bool,
}

impl From<EngineError> for AppErrorPayload {
    fn from(err: EngineError) -> Self {
        match err {
            EngineError::Validation(msg) => Self {
                code: AppErrorCode::ValidationError,
                user_message: msg.clone(),
                message: msg,
                recoverable: true,
            },
            EngineError::NotFound(msg) => Self {
                code: AppErrorCode::NotFound,
                user_message: "The requested media file or resource could not be found.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::PermissionDenied(msg) => Self {
                code: AppErrorCode::PermissionDenied,
                user_message: "Permission denied while accessing the selected file.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::PathSecurity(msg) => Self {
                code: AppErrorCode::PathSecurityError,
                user_message: "The file path was rejected by desktop security validation.".into(),
                message: msg,
                recoverable: false,
            },
            EngineError::MediaProbeFailed(msg) => Self {
                code: AppErrorCode::MediaProbeFailed,
                user_message: "Could not read metadata from the selected media file.".into(),
                message: msg,
                recoverable: false,
            },
            EngineError::UnsupportedFormat(msg) => Self {
                code: AppErrorCode::UnsupportedFormat,
                user_message: "This media format or required filter is not supported.".into(),
                message: msg,
                recoverable: false,
            },
            EngineError::FfmpegNotAvailable(msg) => Self {
                code: AppErrorCode::FfmpegNotAvailable,
                user_message: "FFmpeg or FFprobe was not found on this system.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::FfmpegExecutionFailed(msg) => Self {
                code: AppErrorCode::FfmpegExecutionFailed,
                user_message: "Media processing failed while running FFmpeg.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::AiExecutionFailed(msg) => Self {
                code: AppErrorCode::AiExecutionFailed,
                user_message: msg.clone(),
                message: msg,
                recoverable: true,
            },
            EngineError::JobCancelled(msg) => Self {
                code: AppErrorCode::JobCancelled,
                user_message: "The media processing task was cancelled.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::ExportVerificationFailed(msg) => Self {
                code: AppErrorCode::ExportVerificationFailed,
                user_message: "The exported file could not be verified.".into(),
                message: msg,
                recoverable: true,
            },
            EngineError::Storage(msg) => Self {
                code: AppErrorCode::StorageError,
                user_message: "Could not read or write local project storage.".into(),
                message: msg,
                recoverable: true,
            },
        }
    }
}

