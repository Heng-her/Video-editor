import type { SubtitleCue, SubtitleDisplayMode } from '@videoforge/project-schema';
import { isNonNegativeIntMs } from '@videoforge/shared';

/** Formats integer milliseconds as canonical SubRip timestamp (`HH:MM:SS,mmm`). */
export function formatSrtTimestamp(ms: number): string {
  if (!isNonNegativeIntMs(ms)) {
    throw new RangeError('SRT timestamp requires a non-negative integer in milliseconds.');
  }
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const millis = ms % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

/** Resolves cue text for the requested display mode (`source`, `translated`, or `bilingual`). */
export function resolveCueDisplayText(cue: SubtitleCue, mode: SubtitleDisplayMode): string {
  const translated = cue.translatedText?.trim();
  if (mode === 'translated') {
    return translated && translated.length > 0 ? translated : cue.text;
  }
  if (mode === 'bilingual' && translated && translated.length > 0) {
    return `${cue.text}\n${translated}`;
  }
  return cue.text;
}

/** Serializes timed cues into a standard UTF-8 `.srt` subtitle document. */
export function buildSrtDocument(
  cues: readonly SubtitleCue[],
  mode: SubtitleDisplayMode = 'source',
): string {
  return cues
    .map((cue, index) => {
      const start = formatSrtTimestamp(cue.startMs);
      const end = formatSrtTimestamp(cue.endMs);
      const body = resolveCueDisplayText(cue, mode);
      return `${index + 1}\n${start} --> ${end}\n${body}`;
    })
    .join('\n\n')
    .concat(cues.length > 0 ? '\n' : '');
}

/** Joins subtitle cues into clean readable plain text paragraphs. */
export function buildPlainTextDocument(
  cues: readonly SubtitleCue[],
  mode: SubtitleDisplayMode = 'source',
): string {
  return cues
    .map((cue) => resolveCueDisplayText(cue, mode))
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

/** Finds the active subtitle cue covering `playheadMs` (`[startMs, endMs)`). */
export function findActiveSubtitleCue(
  cues: readonly SubtitleCue[],
  playheadMs: number,
): SubtitleCue | null {
  if (!Number.isFinite(playheadMs) || playheadMs < 0) {
    return null;
  }
  for (const cue of cues) {
    if (playheadMs >= cue.startMs && playheadMs < cue.endMs) {
      return cue;
    }
  }
  return null;
}

