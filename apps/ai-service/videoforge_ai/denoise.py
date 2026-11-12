from __future__ import annotations

import hashlib
import os
import urllib.error
import urllib.request
import wave
from pathlib import Path
from typing import Any, Callable

DFN3_RELEASE_BASE = (
    "https://github.com/wuxuedaifu/deepfilter-stream/releases/download/model-dfn3-512-v1"
)
DFN3_SAMPLE_RATE = 48_000
DFN3_FRAME_SIZE = 512

DFN3_ASSETS: dict[str, str] = {
    "denoiser_model.onnx": "b758c49d6708a5b7979e3de185705a8a4915076c862fb17b1b304d9a72b75cdc",
    "initial_states.npz": "1165503707b8859a6b650b6bb0dc5b6c55d30c2779d87502f97a77102b5d3872",
    "meta.json": "f069011a01849629ad23fbb1d00f4417cf106d5e316e3f7fbcba65cce3440818",
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(1 << 20)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def resolve_deepfilternet_assets(
    cache_dir: Path,
    progress_cb: Callable[[str], None] | None = None,
) -> dict[str, Path]:
    """Ensures DeepFilterNet3 ONNX assets are present and SHA-256 verified in cache."""
    override_dir = os.environ.get("DEEPFILTER_STREAM_MODEL_DIR", "").strip()
    if override_dir:
        candidate = Path(override_dir).resolve()
        if all((candidate / name).is_file() for name in DFN3_ASSETS):
            return {name: candidate / name for name in DFN3_ASSETS}
        raise FileNotFoundError(
            f"DEEPFILTER_STREAM_MODEL_DIR '{candidate}' is missing DeepFilterNet3 ONNX files."
        )

    target_dir = cache_dir / "deepfilternet3" / "dfn3-512-v1"
    target_dir.mkdir(parents=True, exist_ok=True)

    missing = [
        name
        for name, expected_hash in DFN3_ASSETS.items()
        if not (target_dir / name).is_file() or sha256_file(target_dir / name) != expected_hash
    ]

    if missing and progress_cb:
        progress_cb("Downloading DeepFilterNet3 AI noise reduction model (~13 MB)...")

    for name in missing:
        expected_hash = DFN3_ASSETS[name]
        dst = target_dir / name
        tmp_dst = target_dir / f"{name}.part"
        url = f"{DFN3_RELEASE_BASE}/{name}"
        try:
            urllib.request.urlretrieve(url, tmp_dst)
        except (urllib.error.URLError, OSError) as exc:
            if tmp_dst.exists():
                tmp_dst.unlink(missing_ok=True)
            raise RuntimeError(
                f"Failed to download DeepFilterNet3 model file '{name}': {exc}"
            ) from exc

        actual_hash = sha256_file(tmp_dst)
        if actual_hash != expected_hash:
            tmp_dst.unlink(missing_ok=True)
            raise RuntimeError(
                f"SHA-256 verification failed for '{name}': expected {expected_hash}, got {actual_hash}."
            )
        os.replace(tmp_dst, dst)

    return {name: target_dir / name for name in DFN3_ASSETS}


def strength_to_atten_lim_db(strength_percent: int) -> float | None:
    """Maps 0..100 UI noise suppression percentage to DeepFilterNet attenuation limit (dB)."""
    clamped = max(0, min(100, int(strength_percent)))
    if clamped >= 98:
        return None
    return 3.0 + (clamped / 100.0) * 33.0


def denoise_channel_frames(
    samples: Any,
    session: Any,
    input_names: list[str],
    output_names: list[str],
    init_states: dict[str, Any],
    frame_size: int = DFN3_FRAME_SIZE,
    atten_lim_db: float | None = None,
    progress_cb: Callable[[int, int], None] | None = None,
) -> Any:
    """Runs frame-by-frame DeepFilterNet3 ONNX inference on a single 1D float32 48kHz channel."""
    import numpy as np

    total_samples = int(samples.shape[0])
    if total_samples == 0:
        return samples.astype(np.float32, copy=True)

    remainder = total_samples % frame_size
    pad_len = (frame_size - remainder) if remainder else 0
    padded = (
        np.concatenate([samples, np.zeros(pad_len, dtype=np.float32)])
        if pad_len > 0
        else np.ascontiguousarray(samples, dtype=np.float32)
    )

    states = {k: v.copy() for k, v in init_states.items()}
    dry_lim = float(10.0 ** (-atten_lim_db / 20.0)) if atten_lim_db is not None else 0.0
    prev_dry = np.zeros(frame_size, dtype=np.float32)

    out_chunks: list[Any] = []
    num_frames = int(padded.shape[0]) // frame_size

    for frame_idx in range(num_frames):
        start = frame_idx * frame_size
        frame = np.ascontiguousarray(padded[start : start + frame_size], dtype=np.float32)
        feeds: dict[str, Any] = {"input_frame": frame}
        feeds.update(states)

        outputs = session.run(output_names, feeds)
        enhanced = np.asarray(outputs[0], dtype=np.float32).reshape(-1)
        for name, next_val in zip(input_names[1:], outputs[1:]):
            states[name] = next_val

        if atten_lim_db is not None:
            enhanced = dry_lim * prev_dry + (1.0 - dry_lim) * enhanced
            prev_dry = frame

        out_chunks.append(enhanced)
        if progress_cb and (frame_idx % 48 == 0 or frame_idx + 1 == num_frames):
            progress_cb(min(total_samples, (frame_idx + 1) * frame_size), total_samples)

    merged = np.concatenate(out_chunks)[:total_samples]
    return np.clip(merged, -0.99, 0.99)


def denoise_wav_deepfilternet(
    input_wav: Path,
    output_wav: Path,
    cache_dir: Path,
    strength_percent: int = 75,
    status_cb: Callable[[float, int, int, str], None] | None = None,
) -> dict[str, Any]:
    """Applies DeepFilterNet3 AI speech enhancement on a 48kHz 16-bit PCM WAV copy."""
    import numpy as np
    import onnxruntime as ort

    if not input_wav.is_file():
        raise FileNotFoundError(f"Denoise input WAV not found: {input_wav}")

    with wave.open(str(input_wav), "rb") as reader:
        channels = reader.getnchannels()
        sample_width = reader.getsampwidth()
        sample_rate = reader.getframerate()
        n_frames = reader.getnframes()
        raw_bytes = reader.readframes(n_frames)

    if sample_width != 2:
        raise ValueError(f"Expected 16-bit PCM WAV input, got sample_width={sample_width}.")
    if sample_rate != DFN3_SAMPLE_RATE:
        raise ValueError(
            f"DeepFilterNet3 requires {DFN3_SAMPLE_RATE}Hz WAV input, got {sample_rate}Hz."
        )
    if channels < 1:
        raise ValueError("Input WAV has no audio channels.")

    duration_ms = max(1, int(round((n_frames / sample_rate) * 1000)))
    assets = resolve_deepfilternet_assets(
        cache_dir,
        progress_cb=(
            lambda msg: status_cb(8.0, 0, duration_ms, msg) if status_cb else None
        ),
    )

    if status_cb:
        status_cb(15.0, 0, duration_ms, "Initializing DeepFilterNet3 ONNX runtime...")

    pcm_int16 = np.frombuffer(raw_bytes, dtype=np.int16)
    pcm_float = (pcm_int16.astype(np.float32) / 32768.0).reshape(-1, channels)

    if strength_percent <= 0 or n_frames == 0:
        enhanced_matrix = pcm_float.copy()
    else:
        so = ort.SessionOptions()
        session = ort.InferenceSession(
            str(assets["denoiser_model.onnx"]),
            sess_options=so,
            providers=["CPUExecutionProvider"],
        )
        input_names = [inp.name for inp in session.get_inputs()]
        output_names = [out.name for out in session.get_outputs()]
        frame_size = int(session.get_inputs()[0].shape[0] or DFN3_FRAME_SIZE)

        with np.load(assets["initial_states.npz"]) as npz:
            init_states = {name: npz[name].astype(np.float32) for name in input_names[1:]}

        atten_lim_db = strength_to_atten_lim_db(strength_percent)
        out_channels: list[Any] = []

        for ch_idx in range(channels):
            def on_ch_progress(done_samples: int, total_samples: int, ch: int = ch_idx) -> None:
                if not status_cb:
                    return
                ch_fraction = done_samples / max(1, total_samples)
                overall = (ch + ch_fraction) / channels
                pct = 15.0 + overall * 80.0
                proc_ms = int(round(duration_ms * ch_fraction))
                status_cb(
                    pct,
                    proc_ms,
                    duration_ms,
                    f"Denoising speech with DeepFilterNet3 (ch {ch + 1}/{channels})...",
                )

            cleaned_ch = denoise_channel_frames(
                pcm_float[:, ch_idx],
                session=session,
                input_names=input_names,
                output_names=output_names,
                init_states=init_states,
                frame_size=frame_size,
                atten_lim_db=atten_lim_db,
                progress_cb=on_ch_progress,
            )
            out_channels.append(cleaned_ch)

        enhanced_matrix = np.column_stack(out_channels)

    out_int16 = np.clip(np.round(enhanced_matrix * 32767.0), -32768, 32767).astype(np.int16)

    output_wav.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = output_wav.with_suffix(".wav.tmp")
    with wave.open(str(tmp_out), "wb") as writer:
        writer.setnchannels(channels)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(out_int16.tobytes())
    os.replace(tmp_out, output_wav)

    return {
        "outputPath": str(output_wav),
        "sampleRate": sample_rate,
        "channels": channels,
        "durationMs": duration_ms,
        "engineUsed": "deepfilternet",
    }

