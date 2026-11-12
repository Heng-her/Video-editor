const WINDOWS_RESERVED_BASENAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * Checks whether a path contains null bytes or parent-directory traversal (`..`) segments.
 * Pure string inspection to catch traversal early before native canonicalization.
 */
export function hasPathTraversal(rawPath: string): boolean {
  if (rawPath.includes('\0')) {
    return true;
  }
  const segments = rawPath.split(/[/\\]+/);
  return segments.some((segment) => segment === '..');
}

/** Normalizes slashes and trims trailing separators for cross-platform path comparisons. */
export function normalizePathSlashes(rawPath: string): string {
  const normalized = rawPath.replaceAll('\\', '/').replace(/\/{2,}/g, '/');
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Compares two file paths conservatively without OS filesystem access.
 * Windows drive-letter paths (e.g. `C:/...`) are compared case-insensitively.
 */
export function pathsEqualNormalized(pathA: string, pathB: string): boolean {
  const normA = normalizePathSlashes(pathA.trim());
  const normB = normalizePathSlashes(pathB.trim());
  const isWindowsDrive = /^[a-zA-Z]:\//.test(normA) || /^[a-zA-Z]:\//.test(normB);
  return isWindowsDrive ? normA.toLowerCase() === normB.toLowerCase() : normA === normB;
}

/**
 * Sanitizes an untrusted file name (without directory separators) so it is safe on
 * Windows, macOS, and Linux filesystems.
 */
export function sanitizeFileName(rawName: string, fallback = 'untitled'): string {
  // eslint-disable-next-line no-control-regex
  const withoutControlChars = rawName.replace(/[\x00-\x1f\x7f]/g, '');
  const replacedUnsafe = withoutControlChars.replace(/[<>:"/\\|?*]/g, '_');
  const collapsed = replacedUnsafe.trim().replace(/\s+/g, ' ').replace(/[. ]+$/g, '');

  if (collapsed.length === 0 || collapsed === '.' || collapsed === '..') {
    return fallback;
  }

  const baseName = collapsed.split('.')[0]?.toUpperCase() ?? '';
  if (WINDOWS_RESERVED_BASENAMES.has(baseName)) {
    return `_${collapsed}`;
  }

  return collapsed;
}

