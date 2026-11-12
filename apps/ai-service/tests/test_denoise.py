import contextlib
import io
import os
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

AI_ROOT = Path(__file__).resolve().parents[1]
if str(AI_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_ROOT))

import numpy as np

from videoforge_ai.denoise import (
    DFN3_FRAME_SIZE,
    DFN3_SAMPLE_RATE,
    denoise_wav_deepfilternet,
    resolve_deepfilternet_assets,
    strength_to_atten_lim_db,
)
from videoforge_ai.worker import check_capabilities


class _FakeTensorMeta:
    def __init__(self, name: str, shape: list[int]) -> None:
        self.name = name
        self.shape = shape


class _FakeOrtSession:
    """Attenuates input samples by half to verify per-frame streaming and state carry-over."""

    def __init__(self, model_path: str, **_kwargs) -> None:
        self.model_path = model_path
        self.calls = 0

    def get_inputs(self) -> list[_FakeTensorMeta]:
        return [
            _FakeTensorMeta("input_frame", [DFN3_FRAME_SIZE]),
            _FakeTensorMeta("state_a", [1, 4]),
        ]

    def get_outputs(self) -> list[_FakeTensorMeta]:
        return [
            _FakeTensorMeta("output_frame", [DFN3_FRAME_SIZE]),
            _FakeTensorMeta("next_state_a", [1, 4]),
        ]

    def run(self, _output_names: list[str], feeds: dict[str, np.ndarray]) -> list[np.ndarray]:
        self.calls += 1
        frame = feeds["input_frame"]
        state = feeds["state_a"]
        enhanced = (frame * 0.5).astype(np.float32)
        next_state = (state + 1.0).astype(np.float32)
        return [enhanced, next_state]


def _write_pcm16_wav(path: Path, samples_matrix: np.ndarray, sample_rate: int) -> None:
    int16 = np.clip(np.round(samples_matrix * 32767.0), -32768, 32767).astype(np.int16)
    channels = 1 if samples_matrix.ndim == 1 else samples_matrix.shape[1]
    with wave.open(str(path), "wb") as writer:
        writer.setnchannels(channels)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(int16.tobytes())


class DenoiseHelpersTest(unittest.TestCase):
    def test_strength_to_atten_lim_db_maps_bounds(self) -> None:
        self.assertIsNone(strength_to_atten_lim_db(100))
        self.assertIsNone(strength_to_atten_lim_db(98))
        self.assertAlmostEqual(strength_to_atten_lim_db(0) or 0.0, 3.0)
        mid = strength_to_atten_lim_db(50)
        self.assertIsNotNone(mid)
        self.assertAlmostEqual(mid or 0.0, 19.5)

    def test_resolve_deepfilternet_assets_honors_override_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            model_dir = Path(tmp) / "custom-dfn"
            model_dir.mkdir(parents=True, exist_ok=True)
            for fname in ("denoiser_model.onnx", "initial_states.npz", "meta.json"):
                (model_dir / fname).write_bytes(b"stub")

            with mock.patch.dict(os.environ, {"DEEPFILTER_STREAM_MODEL_DIR": str(model_dir)}):
                resolved = resolve_deepfilternet_assets(Path(tmp) / "unused-cache")
                self.assertEqual(resolved["denoiser_model.onnx"], model_dir / "denoiser_model.onnx")

    def test_denoise_wav_deepfilternet_stereo_and_anti_clipping(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model_dir = root / "dfn-model"
            model_dir.mkdir(parents=True, exist_ok=True)
            (model_dir / "denoiser_model.onnx").write_bytes(b"fake-onnx")
            (model_dir / "meta.json").write_text("{}", encoding="utf-8")
            np.savez(model_dir / "initial_states.npz", state_a=np.zeros((1, 4), dtype=np.float32))

            in_wav = root / "in.wav"
            out_wav = root / "out.wav"

            # 1200 frames (non-multiple of 512) stereo 48kHz PCM WAV
            t = np.linspace(0.0, 1.0, 1200, dtype=np.float32)
            left = 0.8 * np.sin(2.0 * np.pi * 10.0 * t)
            right = 0.4 * np.cos(2.0 * np.pi * 6.0 * t)
            _write_pcm16_wav(in_wav, np.column_stack([left, right]), DFN3_SAMPLE_RATE)

            progress_events: list[tuple[float, str]] = []

            with (
                mock.patch.dict(os.environ, {"DEEPFILTER_STREAM_MODEL_DIR": str(model_dir)}),
                mock.patch("onnxruntime.InferenceSession", _FakeOrtSession),
            ):
                result = denoise_wav_deepfilternet(
                    input_wav=in_wav,
                    output_wav=out_wav,
                    cache_dir=root / "cache",
                    strength_percent=100,
                    status_cb=lambda pct, _p, _d, msg: progress_events.append((pct, msg)),
                )

            self.assertTrue(out_wav.is_file())
            self.assertEqual(result["channels"], 2)
            self.assertEqual(result["sampleRate"], DFN3_SAMPLE_RATE)
            self.assertEqual(result["engineUsed"], "deepfilternet")
            self.assertGreater(len(progress_events), 0)

            with wave.open(str(out_wav), "rb") as reader:
                self.assertEqual(reader.getnchannels(), 2)
                self.assertEqual(reader.getframerate(), DFN3_SAMPLE_RATE)
                self.assertEqual(reader.getnframes(), 1200)
                pcm_out = (
                    np.frombuffer(reader.readframes(1200), dtype=np.int16)
                    .astype(np.float32)
                    .reshape(-1, 2)
                    / 32767.0
                )
            self.assertLess(np.max(np.abs(pcm_out[:, 0])), 0.45)

    def test_denoise_wav_rejects_non_48k_input(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bad_wav = root / "16k.wav"
            _write_pcm16_wav(bad_wav, np.zeros(400, dtype=np.float32), 16_000)

            with self.assertRaises(ValueError):
                denoise_wav_deepfilternet(
                    input_wav=bad_wav,
                    output_wav=root / "out.wav",
                    cache_dir=root / "cache",
                )

    def test_check_capabilities_reports_deepfilternet_and_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            dfn_dir = cache_dir / "deepfilternet3" / "dfn3-512-v1"
            dfn_dir.mkdir(parents=True, exist_ok=True)
            (dfn_dir / "denoiser_model.onnx").write_bytes(b"ok")

            caps = check_capabilities(cache_dir)
            self.assertTrue(caps["deepFilterNetAvailable"])
            self.assertIn("deepfilternet3-dfn3-512", caps["cachedModels"])


if __name__ == "__main__":
    unittest.main()

