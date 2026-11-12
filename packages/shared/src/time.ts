/** Integer timestamp or duration represented in milliseconds to prevent float drift. */
export type Milliseconds = number;

/** Returns true when value is a finite integer >= 0. */
export function isNonNegativeIntMs(value: number): value is Milliseconds {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Returns true when value is a finite integer > 0. */
export function isPositiveIntMs(value: number): value is Milliseconds {
  return Number.isSafeInteger(value) && value > 0;
}

/** Converts seconds (float) to rounded integer milliseconds. */
export function secondsToMs(seconds: number): Milliseconds {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError('Seconds must be a finite non-negative number.');
  }
  return Math.round(seconds * 1000);
}

/** Converts integer milliseconds to seconds. */
export function msToSeconds(ms: Milliseconds): number {
  if (!Number.isFinite(ms)) {
    throw new RangeError('Milliseconds must be a finite number.');
  }
  return ms / 1000;
}

/** Clamps an integer millisecond value into [min, max]. */
export function clampMs(value: Milliseconds, min: Milliseconds, max: Milliseconds): Milliseconds {
  if (min > max) {
    throw new RangeError('min must be <= max.');
  }
  const rounded = Math.round(value);
  return Math.min(max, Math.max(min, rounded));
}

/**
 * Checks whether two half-open intervals [aStart, aEnd) and [bStart, bEnd) overlap.
 * Adjacent intervals where aEnd === bStart do not overlap.
 */
export function rangesOverlapMs(
  aStart: Milliseconds,
  aEnd: Milliseconds,
  bStart: Milliseconds,
  bEnd: Milliseconds,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Formats non-negative milliseconds as HH:MM:SS.mmm. */
export function formatMsTimecode(ms: Milliseconds): string {
  if (!isNonNegativeIntMs(ms)) {
    throw new RangeError('Timecode requires a non-negative safe integer in milliseconds.');
  }
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const millis = ms % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

