pub mod discovery;
pub mod media_ops;
pub mod probe;
pub mod runner;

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

