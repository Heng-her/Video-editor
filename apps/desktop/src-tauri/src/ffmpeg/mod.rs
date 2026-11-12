pub mod audio_ops;
pub mod discovery;
pub mod export_ops;
pub mod khmer_ass;
pub mod media_ops;
pub mod probe;
pub mod runner;

use std::path::Path;
use tokio::process::Command;

/// Prevents Windows GUI builds from flashing console windows when spawning FFmpeg/FFprobe.
pub fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

/// Rounds a pixel dimension to the nearest positive even integer (>= 2) for chroma subsampling compatibility.
pub(crate) fn to_even_dimension(value: f64) -> u32 {
    let rounded = value.round().max(2.0) as u32;
    if rounded % 2 == 0 {
        rounded
    } else {
        rounded + 1
    }
}

/// Checks asynchronously that a path exists as a non-empty regular file.
pub(crate) async fn is_non_empty_file(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

