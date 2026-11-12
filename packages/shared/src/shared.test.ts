import { describe, expect, it } from 'vitest';
import {
  clampMs,
  createAppError,
  err,
  formatMsTimecode,
  hasPathTraversal,
  isNonNegativeIntMs,
  isPositiveIntMs,
  msToSeconds,
  ok,
  pathsEqualNormalized,
  rangesOverlapMs,
  sanitizeFileName,
  secondsToMs,
  toAssetId,
  toProjectId,
} from './index.js';

describe('shared ids', () => {
  it('trims and brands valid ids', () => {
    expect(toProjectId(' proj_1 ')).toBe('proj_1');
    expect(toAssetId('asset_abc')).toBe('asset_abc');
  });

  it('rejects empty or whitespace ids', () => {
    expect(() => toProjectId('   ')).toThrow(RangeError);
    expect(() => toAssetId('')).toThrow(RangeError);
  });
});

describe('shared time utilities', () => {
  it('converts seconds to integer milliseconds without float accumulation', () => {
    expect(secondsToMs(1.2345)).toBe(1235);
    expect(secondsToMs(0)).toBe(0);
    expect(msToSeconds(2500)).toBe(2.5);
  });

  it('validates non-negative and positive integer ms', () => {
    expect(isNonNegativeIntMs(0)).toBe(true);
    expect(isPositiveIntMs(0)).toBe(false);
    expect(isPositiveIntMs(1)).toBe(true);
    expect(isNonNegativeIntMs(1.5)).toBe(false);
    expect(isNonNegativeIntMs(-10)).toBe(false);
  });

  it('clamps, checks overlap, and formats timecodes accurately', () => {
    expect(clampMs(150, 0, 100)).toBe(100);
    expect(clampMs(-5, 0, 100)).toBe(0);
    expect(rangesOverlapMs(0, 1000, 1000, 2000)).toBe(false);
    expect(rangesOverlapMs(0, 1001, 1000, 2000)).toBe(true);
    expect(formatMsTimecode(3723045)).toBe('01:02:03.045');
  });
});

describe('shared errors & Result', () => {
  it('constructs ok, err, and structured AppError', () => {
    const success = ok(42);
    const failure = err(
      createAppError('FFMPEG_NOT_AVAILABLE', 'ffmpeg binary not found', {
        userMessage: 'FFmpeg is required for media processing.',
        recoverable: true,
      }),
    );

    expect(success).toEqual({ ok: true, value: 42 });
    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error.code).toBe('FFMPEG_NOT_AVAILABLE');
      expect(failure.error.userMessage).toBe('FFmpeg is required for media processing.');
    }
  });
});

describe('shared path utilities', () => {
  it('detects path traversal and null bytes across platforms', () => {
    expect(hasPathTraversal('../secret.mp4')).toBe(true);
    expect(hasPathTraversal('media\\..\\secret.mp4')).toBe(true);
    expect(hasPathTraversal('video\0.mp4')).toBe(true);
    expect(hasPathTraversal('C:\\Users\\demo\\video..clip.mp4')).toBe(false);
  });

  it('compares Windows drive paths case-insensitively and normalizes slashes', () => {
    expect(pathsEqualNormalized('C:\\Users\\Demo\\clip.mp4', 'c:/users/demo/clip.mp4')).toBe(true);
    expect(pathsEqualNormalized('/tmp/in.mp4', '/tmp/out.mp4')).toBe(false);
  });

  it('sanitizes unsafe filenames and Windows reserved device names', () => {
    expect(sanitizeFileName('My:Video*Test?.mp4')).toBe('My_Video_Test_.mp4');
    expect(sanitizeFileName('CON.mp4')).toBe('_CON.mp4');
    expect(sanitizeFileName('   ...  ')).toBe('untitled');
  });
});

