from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence

NLLB_CT2_REPO_ID = "mydubber-org/nllb-200-distilled-600M-ct2-int8"
NLLB_SPM_FALLBACK_REPO_ID = "facebook/nllb-200-distilled-600M"

NLLB_LANG_TAGS = {
    "km": "khm_Khmr",
    "en": "eng_Latn",
}


@dataclass(frozen=True)
class SubtitleCue:
    """Single timed subtitle entry with millisecond boundaries and optional translation."""

    id: str
    start_ms: int
    end_ms: int
    text: str
    translated_text: str | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "startMs": self.start_ms,
            "endMs": self.end_ms,
            "text": self.text,
        }
        if self.translated_text:
            payload["translatedText"] = self.translated_text
        return payload


def normalize_lang_code(raw: str | None) -> str:
    """Normalizes Whisper/user language tags into canonical codes (`km`, `en`, or raw)."""
    if not raw:
        return "auto"
    cleaned = raw.strip().lower().replace("_", "-")
    if cleaned in {"km", "khm", "khmer"} or cleaned.startswith("km-"):
        return "km"
    if cleaned in {"en", "eng", "english"} or cleaned.startswith("en-"):
        return "en"
    if cleaned == "auto":
        return "auto"
    return cleaned


def needs_translation(detected_source_lang: str, target_lang: str) -> bool:
    """Returns True when translation should run between distinct source and target languages."""
    if target_lang == "same":
        return False
    return normalize_lang_code(detected_source_lang) != normalize_lang_code(target_lang)


def format_srt_timestamp(ms: int) -> str:
    """Formats non-negative integer milliseconds as SubRip (`HH:MM:SS,mmm`)."""
    clamped = max(0, int(ms))
    total_seconds = clamped // 1000
    hours = total_seconds // 3600
    minutes = (total_seconds % 3600) // 60
    seconds = total_seconds % 60
    millis = clamped % 1000
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def cues_to_srt(cues: Sequence[SubtitleCue], use_translated: bool = False) -> str:
    """Formats cues cleanly as UTF-8 SRT subtitle text."""
    blocks: list[str] = []
    for idx, cue in enumerate(cues, start=1):
        body = (cue.translated_text or cue.text) if use_translated else cue.text
        blocks.append(
            f"{idx}\n{format_srt_timestamp(cue.start_ms)} --> {format_srt_timestamp(cue.end_ms)}\n{body}"
        )
    return ("\n\n".join(blocks) + "\n") if blocks else ""


def clean_segments_to_cues(raw_segments: Sequence[tuple[float, float, str]]) -> list[SubtitleCue]:
    """Converts float second Whisper segments into validated non-overlapping integer-ms cues."""
    cues: list[SubtitleCue] = []
    prev_end_ms = 0
    for index, (start_sec, end_sec, raw_text) in enumerate(raw_segments, start=1):
        text = raw_text.strip()
        if not text:
            continue
        start_ms = max(prev_end_ms, int(round(max(0.0, start_sec) * 1000)))
        end_ms = max(start_ms + 250, int(round(max(0.0, end_sec) * 1000)))
        prev_end_ms = end_ms
        cues.append(SubtitleCue(id=f"cue_{index}", start_ms=start_ms, end_ms=end_ms, text=text))
    return cues


def resolve_nllb_assets(cache_dir: Path, progress_cb: Callable[[str], None] | None = None) -> tuple[Path, Path]:
    """Ensures NLLB-200 CTranslate2 weights and SentencePiece model are cached locally."""
    from huggingface_hub import hf_hub_download, snapshot_download

    nllb_dir = cache_dir / "nllb-200-distilled-600M-ct2-int8"
    if progress_cb:
        progress_cb("Preparing offline NLLB-200 translation model (Khmer <-> English)...")

    model_path = Path(
        snapshot_download(
            repo_id=NLLB_CT2_REPO_ID,
            local_dir=str(nllb_dir),
            cache_dir=str(cache_dir / "hf-hub"),
        )
    )

    spm_candidates = [
        model_path / "sentencepiece.bpe.model",
        model_path / "flores200_sacrebleu_tokenizer_spm.model",
    ]
    spm_path = next((p for p in spm_candidates if p.is_file()), None)
    if spm_path is None:
        downloaded_spm = hf_hub_download(
            repo_id=NLLB_SPM_FALLBACK_REPO_ID,
            filename="sentencepiece.bpe.model",
            cache_dir=str(cache_dir / "hf-hub"),
        )
        spm_path = Path(downloaded_spm)

    return model_path, spm_path


def translate_texts_offline_nllb(
    texts: Sequence[str],
    source_lang: str,
    target_lang: str,
    cache_dir: Path,
    device: str = "cpu",
    progress_cb: Callable[[str], None] | None = None,
) -> list[str]:
    """Translates subtitle texts between English and Khmer locally via CTranslate2 NLLB-200."""
    if not texts:
        return []

    src_tag = NLLB_LANG_TAGS.get(normalize_lang_code(source_lang))
    tgt_tag = NLLB_LANG_TAGS.get(normalize_lang_code(target_lang))
    if not src_tag or not tgt_tag:
        raise ValueError(
            f"Offline NLLB translation currently supports Khmer ('km') and English ('en'), got '{source_lang}' -> '{target_lang}'."
        )

    import ctranslate2
    import sentencepiece as spm

    model_dir, spm_file = resolve_nllb_assets(cache_dir, progress_cb=progress_cb)
    sp = spm.SentencePieceProcessor()
    sp.load(str(spm_file))

    compute_type = "int8_float16" if device == "cuda" else "int8"
    translator = ctranslate2.Translator(
        str(model_dir),
        device=device,
        compute_type=compute_type,
    )

    if progress_cb:
        progress_cb(f"Translating {len(texts)} subtitle segment(s) with offline NLLB-200...")

    tokenized_inputs = [
        [src_tag] + list(sp.encode_as_pieces(item)) + ["</s>"] for item in texts
    ]
    target_prefixes = [[tgt_tag] for _ in texts]

    results = translator.translate_batch(
        tokenized_inputs,
        target_prefix=target_prefixes,
        beam_size=4,
        max_decoding_length=256,
        max_batch_size=16,
    )

    decoded: list[str] = []
    for idx, res in enumerate(results):
        hyp_tokens = list(res.hypotheses[0]) if res.hypotheses else []
        if hyp_tokens and hyp_tokens[0] == tgt_tag:
            hyp_tokens = hyp_tokens[1:]
        text = sp.decode(hyp_tokens).strip()
        decoded.append(text if text else texts[idx])
    return decoded


def translate_texts_gemini(
    texts: Sequence[str],
    source_lang: str,
    target_lang: str,
    api_key: str,
    progress_cb: Callable[[str], None] | None = None,
) -> list[str]:
    """Translates subtitle cues via Gemini API using an explicit user-supplied API key."""
    if not texts:
        return []
    cleaned_key = api_key.strip()
    if not cleaned_key:
        raise ValueError("Gemini API key is empty.")

    target_name = "Khmer (ភាសាខ្មែរ)" if normalize_lang_code(target_lang) == "km" else "English"
    source_name = (
        "Khmer (ភាសាខ្មែរ)"
        if normalize_lang_code(source_lang) == "km"
        else "English"
        if normalize_lang_code(source_lang) == "en"
        else "the spoken language"
    )

    if progress_cb:
        progress_cb(f"Translating {len(texts)} segment(s) to {target_name} via Gemini...")

    prompt = (
        f"Translate each subtitle line from {source_name} into natural, accurate {target_name}. "
        "Preserve meaning, standard Unicode spacing/orthography, and return ONLY a JSON array of strings "
        "with the exact same length and order as the input array.\n\n"
        f"Input JSON array:\n{json.dumps(list(texts), ensure_ascii=False)}"
    )

    body = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
        }
    ).encode("utf-8")

    endpoint = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"gemini-2.5-flash:generateContent?key={cleaned_key}"
    )
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw_payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini translation request failed (HTTP {exc.code}): {err_body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Network error contacting Gemini translation service: {exc.reason}") from exc

    candidates = raw_payload.get("candidates") or []
    parts = (candidates[0].get("content") or {}).get("parts") or [] if candidates else []
    text_json = parts[0].get("text", "") if parts else ""
    parsed = json.loads(text_json)
    if not isinstance(parsed, list) or len(parsed) != len(texts):
        raise RuntimeError("Gemini translation returned an unexpected JSON shape.")

    return [str(item).strip() or texts[i] for i, item in enumerate(parsed)]

