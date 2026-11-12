from __future__ import annotations

import argparse
import importlib.util
import json
import os
import platform
import sys
import wave
from pathlib import Path
from typing import Any

from videoforge_ai.denoise import denoise_wav_deepfilternet
from videoforge_ai.subtitles import (
    SubtitleCue,
    clean_segments_to_cues,
    needs_translation,
    normalize_lang_code,
    translate_texts_gemini,
    translate_texts_offline_nllb,
)


def _configure_stdio() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def emit_progress(
    stage: str,
    percent: float,
    processed_ms: int,
    total_ms: int,
    message: str,
) -> None:
    payload = {
        "type": "progress",
        "stage": stage,
        "percent": round(max(0.0, min(100.0, percent)), 2),
        "processedMs": max(0, int(processed_ms)),
        "totalMs": max(0, int(total_ms)),
        "message": message,
    }
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def default_cache_dir(raw_cache_dir: str | None) -> Path:
    if raw_cache_dir and raw_cache_dir.strip():
        path = Path(raw_cache_dir).expanduser().resolve()
    else:
        path = (Path.home() / ".cache" / "videoforge-ai").resolve()
    path.mkdir(parents=True, exist_ok=True)
    return path


def detect_cuda_available() -> bool:
    if importlib.util.find_spec("ctranslate2") is None:
        return False
    try:
        import ctranslate2

        return int(ctranslate2.get_cuda_device_count()) > 0
    except Exception:
        return False


def discover_cached_models(cache_dir: Path) -> list[str]:
    cached: list[str] = []
    if not cache_dir.is_dir():
        return cached

    hf_hub_dir = cache_dir / "hf-hub"
    if hf_hub_dir.is_dir():
        for entry in sorted(hf_hub_dir.iterdir()):
            if entry.is_dir() and entry.name.startswith("models--"):
                model_label = entry.name.removeprefix("models--").replace("--", "/")
                cached.append(model_label)

    nllb_dir = cache_dir / "nllb-200-distilled-600M-ct2-int8"
    if nllb_dir.is_dir() and (nllb_dir / "model.bin").is_file():
        cached.append("nllb-200-distilled-600M-ct2-int8")

    dfn_model = cache_dir / "deepfilternet3" / "dfn3-512-v1" / "denoiser_model.onnx"
    if dfn_model.is_file():
        cached.append("deepfilternet3-dfn3-512")

    return cached


def check_capabilities(cache_dir: Path) -> dict[str, Any]:
    faster_whisper_ok = importlib.util.find_spec("faster_whisper") is not None
    ct2_ok = importlib.util.find_spec("ctranslate2") is not None
    spm_ok = importlib.util.find_spec("sentencepiece") is not None
    hf_ok = importlib.util.find_spec("huggingface_hub") is not None
    ort_ok = importlib.util.find_spec("onnxruntime") is not None
    numpy_ok = importlib.util.find_spec("numpy") is not None
    offline_translation_ok = ct2_ok and spm_ok and hf_ok
    deepfilternet_ok = ort_ok and numpy_ok

    issues: list[str] = []
    if not faster_whisper_ok:
        issues.append("Missing Python package 'faster-whisper'.")
    if not offline_translation_ok:
        missing = [
            pkg
            for pkg, ok in [
                ("ctranslate2", ct2_ok),
                ("sentencepiece", spm_ok),
                ("huggingface-hub", hf_ok),
            ]
            if not ok
        ]
        issues.append(
            f"Offline translation unavailable (missing: {', '.join(missing)})."
        )
    if not deepfilternet_ok:
        missing_dfn = [
            pkg
            for pkg, ok in [("onnxruntime", ort_ok), ("numpy", numpy_ok)]
            if not ok
        ]
        issues.append(
            f"DeepFilterNet3 AI denoising unavailable (missing: {', '.join(missing_dfn)})."
        )

    return {
        "pythonAvailable": True,
        "pythonVersion": platform.python_version(),
        "fasterWhisperAvailable": faster_whisper_ok,
        "offlineTranslationAvailable": offline_translation_ok,
        "deepFilterNetAvailable": deepfilternet_ok,
        "cudaAvailable": detect_cuda_available(),
        "modelCacheDir": str(cache_dir),
        "cachedModels": discover_cached_models(cache_dir),
        "issues": issues,
    }


def read_wav_duration_ms(audio_path: Path) -> int:
    try:
        with wave.open(str(audio_path), "rb") as wav_file:
            rate = wav_file.getframerate()
            frames = wav_file.getnframes()
            if rate > 0 and frames >= 0:
                return int(round((frames / rate) * 1000))
    except Exception:
        return 0
    return 0


def atomic_write_json(target_path: Path, payload: dict[str, Any]) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_suffix(target_path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, target_path)


def run_transcribe(args: argparse.Namespace) -> int:
    audio_path = Path(args.audio).resolve()
    if not audio_path.is_file():
        raise FileNotFoundError(f"Audio input file not found: {audio_path}")

    cache_dir = default_cache_dir(args.cache_dir)
    hf_cache_dir = cache_dir / "hf-hub"
    hf_cache_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("TQDM_DISABLE", "1")

    total_ms = max(1, read_wav_duration_ms(audio_path))
    warnings: list[str] = []

    emit_progress(
        "preparing",
        5.0,
        0,
        total_ms,
        f"Loading Whisper model '{args.model}' (first run may download weights)...",
    )

    from faster_whisper import WhisperModel

    device = "cuda" if detect_cuda_available() else "cpu"
    compute_type = "float16" if device == "cuda" else "int8"

    try:
        whisper = WhisperModel(
            args.model,
            device=device,
            compute_type=compute_type,
            download_root=str(hf_cache_dir),
        )
    except Exception as exc:
        if device != "cpu":
            warnings.append(
                f"CUDA execution unavailable for Whisper ({exc}); fell back to CPU int8."
            )
            device = "cpu"
            compute_type = "int8"
            whisper = WhisperModel(
                args.model,
                device="cpu",
                compute_type="int8",
                download_root=str(hf_cache_dir),
            )
        else:
            raise

    norm_source = normalize_lang_code(args.source_lang)
    language_arg = None if norm_source == "auto" else norm_source
    use_whisper_en_translate = (
        args.translation_provider == "none"
        and args.target_lang == "en"
        and norm_source != "en"
    )
    whisper_task = "translate" if use_whisper_en_translate else "transcribe"

    will_translate_after = (
        not use_whisper_en_translate
        and args.translation_provider != "none"
        and args.target_lang != "same"
    )
    transcribe_ceiling = 80.0 if will_translate_after else 95.0

    emit_progress(
        "transcribing",
        12.0,
        0,
        total_ms,
        f"Analyzing speech with Whisper ({args.model}, {device.upper()})...",
    )

    segments_iter, info = whisper.transcribe(
        str(audio_path),
        language=language_arg,
        task=whisper_task,
        vad_filter=True,
        beam_size=5,
    )

    detected_lang = normalize_lang_code(getattr(info, "language", None) or norm_source)
    if detected_lang == "auto":
        detected_lang = "unknown"

    raw_segments: list[tuple[float, float, str]] = []
    for segment in segments_iter:
        raw_segments.append((float(segment.start), float(segment.end), str(segment.text)))
        processed_ms = min(total_ms, max(0, int(round(float(segment.end) * 1000))))
        ratio = processed_ms / total_ms if total_ms > 0 else 0.0
        pct = 12.0 + ratio * (transcribe_ceiling - 12.0)
        emit_progress(
            "transcribing",
            pct,
            processed_ms,
            total_ms,
            f"Transcribed {len(raw_segments)} subtitle segment(s) [{detected_lang}]...",
        )

    cues = clean_segments_to_cues(raw_segments)

    if use_whisper_en_translate and detected_lang != "en":
        cues = [
            SubtitleCue(
                id=cue.id,
                start_ms=cue.start_ms,
                end_ms=cue.end_ms,
                text=cue.text,
                translated_text=cue.text,
            )
            for cue in cues
        ]
        warnings.append(
            "Used Whisper speech-to-English mode (select Offline NLLB-200 or Gemini to also preserve original spoken text)."
        )

    applied_provider = args.translation_provider
    if not cues:
        applied_provider = "none"
        warnings.append("No speech segments were detected in this media file.")
    elif not use_whisper_en_translate and needs_translation(detected_lang, args.target_lang):
        if args.translation_provider == "none":
            warnings.append(
                f"Detected '{detected_lang}' while target was '{args.target_lang}', but translation provider was 'none'."
            )
        elif args.translation_provider == "offline-nllb":
            if detected_lang not in {"km", "en"} or args.target_lang not in {"km", "en"}:
                applied_provider = "none"
                warnings.append(
                    f"Offline NLLB subtitle translation supports Khmer ('km') <-> English ('en'); detected '{detected_lang}' -> '{args.target_lang}' was kept in source language."
                )
            else:
                emit_progress(
                    "translating",
                    83.0,
                    total_ms,
                    total_ms,
                    f"Preparing offline NLLB-200 translation ({detected_lang} -> {args.target_lang})...",
                )
                translated_lines = translate_texts_offline_nllb(
                    [cue.text for cue in cues],
                    source_lang=detected_lang,
                    target_lang=args.target_lang,
                    cache_dir=cache_dir,
                    device=device,
                    progress_cb=lambda msg: emit_progress(
                        "translating", 88.0, total_ms, total_ms, msg
                    ),
                )
                cues = [
                    SubtitleCue(
                        id=cue.id,
                        start_ms=cue.start_ms,
                        end_ms=cue.end_ms,
                        text=cue.text,
                        translated_text=translated_lines[idx],
                    )
                    for idx, cue in enumerate(cues)
                ]
        elif args.translation_provider == "gemini":
            gemini_key = os.environ.get("VIDEOFORGE_GEMINI_API_KEY", "").strip()
            if not gemini_key:
                raise RuntimeError(
                    "Gemini translation was requested, but VIDEOFORGE_GEMINI_API_KEY is missing."
                )
            emit_progress(
                "translating",
                85.0,
                total_ms,
                total_ms,
                f"Translating subtitles ({detected_lang} -> {args.target_lang}) via Gemini...",
            )
            translated_lines = translate_texts_gemini(
                [cue.text for cue in cues],
                source_lang=detected_lang,
                target_lang=args.target_lang,
                api_key=gemini_key,
                progress_cb=lambda msg: emit_progress(
                    "translating", 90.0, total_ms, total_ms, msg
                ),
            )
            cues = [
                SubtitleCue(
                    id=cue.id,
                    start_ms=cue.start_ms,
                    end_ms=cue.end_ms,
                    text=cue.text,
                    translated_text=translated_lines[idx],
                )
                for idx, cue in enumerate(cues)
            ]
    else:
        if args.target_lang == "same" or not needs_translation(detected_lang, args.target_lang):
            applied_provider = "none"

    full_text = "\n".join(cue.text for cue in cues)
    translated_parts = [cue.translated_text for cue in cues if cue.translated_text]

    result_payload: dict[str, Any] = {
        "detectedLanguage": detected_lang,
        "sourceLanguage": norm_source if norm_source in {"auto", "km", "en"} else "auto",
        "targetLanguage": args.target_lang,
        "modelUsed": args.model,
        "translationProvider": applied_provider,
        "cues": [cue.to_dict() for cue in cues],
        "fullText": full_text,
        "warnings": warnings,
    }
    if translated_parts:
        result_payload["translatedFullText"] = "\n".join(
            cue.translated_text or cue.text for cue in cues
        )

    atomic_write_json(Path(args.result_json).resolve(), result_payload)

    emit_progress(
        "completed",
        100.0,
        total_ms,
        total_ms,
        f"Generated {len(cues)} subtitle cue(s) ({detected_lang}).",
    )
    return 0


def run_denoise(args: argparse.Namespace) -> int:
    audio_path = Path(args.audio).resolve()
    output_path = Path(args.output).resolve()
    cache_dir = default_cache_dir(args.cache_dir)
    total_ms = read_wav_duration_ms(audio_path)

    emit_progress(
        "denoising",
        2.0,
        0,
        total_ms,
        "Preparing DeepFilterNet3 AI speech enhancement...",
    )

    def on_status(pct: float, proc_ms: int, dur_ms: int, message: str) -> None:
        emit_progress("denoising", pct, proc_ms, dur_ms, message)

    summary = denoise_wav_deepfilternet(
        input_wav=audio_path,
        output_wav=output_path,
        cache_dir=cache_dir,
        strength_percent=int(args.strength),
        status_cb=on_status,
    )

    if args.result_json:
        atomic_write_json(Path(args.result_json).resolve(), summary)

    done_ms = int(summary.get("durationMs") or total_ms)
    emit_progress(
        "completed",
        100.0,
        done_ms,
        done_ms,
        "DeepFilterNet3 AI noise reduction finished.",
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="VideoForge AI subtitle, translation & denoise worker")
    parser.add_argument("--check-status", action="store_true", help="Print AI environment capabilities JSON")
    parser.add_argument("--transcribe", action="store_true", help="Transcribe WAV audio into timed subtitles")
    parser.add_argument("--denoise", action="store_true", help="Denoise 48kHz PCM WAV audio via DeepFilterNet3")
    parser.add_argument("--audio", type=str, help="Path to PCM WAV input")
    parser.add_argument("--output", type=str, default=None, help="Path to cleaned PCM WAV output")
    parser.add_argument("--strength", type=int, default=75, help="Noise suppression strength (0..100)")
    parser.add_argument("--source-lang", type=str, default="auto", choices=["auto", "km", "en"])
    parser.add_argument("--target-lang", type=str, default="same", choices=["same", "km", "en"])
    parser.add_argument(
        "--model",
        type=str,
        default="small",
        choices=["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"],
    )
    parser.add_argument(
        "--translation-provider",
        type=str,
        default="none",
        choices=["none", "offline-nllb", "gemini"],
    )
    parser.add_argument("--cache-dir", type=str, default=None)
    parser.add_argument("--result-json", type=str, default=None)
    return parser


def main(argv: list[str] | None = None) -> int:
    _configure_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.check_status:
        cache_dir = default_cache_dir(args.cache_dir)
        caps = check_capabilities(cache_dir)
        print(json.dumps(caps, ensure_ascii=False), flush=True)
        return 0

    if args.transcribe:
        if not args.audio or not args.result_json:
            parser.error("--transcribe requires --audio and --result-json")
        return run_transcribe(args)

    if args.denoise:
        if not args.audio or not args.output:
            parser.error("--denoise requires --audio and --output")
        return run_denoise(args)

    parser.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

