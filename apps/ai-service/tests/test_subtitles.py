import json
import sys
import tempfile
import unittest
from pathlib import Path

AI_ROOT = Path(__file__).resolve().parents[1]
if str(AI_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_ROOT))

from videoforge_ai.subtitles import (
    SubtitleCue,
    clean_segments_to_cues,
    cues_to_srt,
    format_srt_timestamp,
    needs_translation,
    normalize_lang_code,
)
from videoforge_ai.worker import check_capabilities, default_cache_dir


class SubtitleHelpersTest(unittest.TestCase):
    def test_normalize_lang_code_handles_khmer_and_english_variants(self) -> None:
        self.assertEqual(normalize_lang_code("km"), "km")
        self.assertEqual(normalize_lang_code("khm"), "km")
        self.assertEqual(normalize_lang_code("Khmer"), "km")
        self.assertEqual(normalize_lang_code("en-US"), "en")
        self.assertEqual(normalize_lang_code(None), "auto")

    def test_needs_translation_respects_same_and_distinct_languages(self) -> None:
        self.assertFalse(needs_translation("km", "same"))
        self.assertFalse(needs_translation("km", "km"))
        self.assertTrue(needs_translation("km", "en"))
        self.assertTrue(needs_translation("en", "km"))

    def test_clean_segments_and_srt_output_preserve_khmer_unicode(self) -> None:
        raw = [
            (0.0, 1.85, "  សួស្តីអ្នកទាំងអស់គ្នា  "),
            (1.9, 2.0, "   "),
            (1.8, 3.4, "Welcome to VideoForge AI"),
        ]
        cues = clean_segments_to_cues(raw)
        self.assertEqual(len(cues), 2)
        self.assertEqual(cues[0].start_ms, 0)
        self.assertEqual(cues[0].end_ms, 1850)
        self.assertGreaterEqual(cues[1].start_ms, cues[0].end_ms)

        translated = [
            SubtitleCue(
                id=cues[0].id,
                start_ms=cues[0].start_ms,
                end_ms=cues[0].end_ms,
                text=cues[0].text,
                translated_text="Hello everyone",
            ),
            SubtitleCue(
                id=cues[1].id,
                start_ms=cues[1].start_ms,
                end_ms=cues[1].end_ms,
                text=cues[1].text,
                translated_text="សូមស្វាគមន៍មកកាន់ VideoForge AI",
            ),
        ]

        self.assertEqual(format_srt_timestamp(3661234), "01:01:01,234")
        srt_translated = cues_to_srt(translated, use_translated=True)
        self.assertIn("Hello everyone", srt_translated)
        self.assertIn("សូមស្វាគមន៍មកកាន់ VideoForge AI", srt_translated)

    def test_worker_check_capabilities_returns_valid_json_shape(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            cache_dir = default_cache_dir(tmpdir)
            caps = check_capabilities(cache_dir)
            encoded = json.dumps(caps, ensure_ascii=False)
            parsed = json.loads(encoded)
            self.assertTrue(parsed["pythonAvailable"])
            self.assertTrue(parsed["fasterWhisperAvailable"])
            self.assertTrue(parsed["offlineTranslationAvailable"])
            self.assertEqual(parsed["modelCacheDir"], str(cache_dir))


if __name__ == "__main__":
    unittest.main()

