import type { MediaProbeResult } from '@videoforge/media-engine';
import {
  MediaAssetSchema,
  type MediaAsset,
  type MediaKind,
} from '@videoforge/project-schema';
import { createAppError, err, ok, toAssetId, type AssetId, type Result } from '@videoforge/shared';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']);
const IMAGE_FORMATS = new Set(['image2', 'png_pipe', 'jpeg_pipe', 'webp_pipe', 'bmp_pipe', 'gif']);

export function extractFileName(localPath: string): string {
  const normalized = localPath.replaceAll('\\', '/');
  const lastSlash = normalized.lastIndexOf('/');
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  return base.trim() || localPath;
}

export function extractFileExtension(localPath: string): string {
  const fileName = extractFileName(localPath);
  const dot = fileName.lastIndexOf('.');
  if (dot < 0 || dot === fileName.length - 1) {
    return '';
  }
  return fileName.slice(dot + 1).toLowerCase();
}

export function inferMediaKind(localPath: string, probe: MediaProbeResult): MediaKind {
  const ext = extractFileExtension(localPath);
  const formats = probe.formatName
    .toLowerCase()
    .split(',')
    .map((part) => part.trim());

  if (IMAGE_EXTENSIONS.has(ext) || formats.some((fmt) => IMAGE_FORMATS.has(fmt))) {
    return 'image';
  }
  if (probe.video) {
    return 'video';
  }
  return 'audio';
}

export function createAssetId(): AssetId {
  const token =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)
      : `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  return toAssetId(`asset_${token}`);
}

export function joinCacheFilePath(dir: string, fileName: string): string {
  const useBackslash = dir.includes('\\') && !dir.includes('/');
  const sep = useBackslash ? '\\' : '/';
  const cleanedDir = dir.endsWith('\\') || dir.endsWith('/') ? dir.slice(0, -1) : dir;
  return `${cleanedDir}${sep}${fileName}`;
}

export function buildMediaAssetFromProbe(params: {
  readonly id?: AssetId;
  readonly path: string;
  readonly probe: MediaProbeResult;
  readonly thumbnailPath?: string;
}): Result<MediaAsset> {
  const kind = inferMediaKind(params.path, params.probe);
  const candidate = {
    id: params.id ?? createAssetId(),
    kind,
    name: extractFileName(params.path),
    originalPath: params.path,
    fileSizeBytes: params.probe.fileSizeBytes,
    modifiedTimeMs: params.probe.modifiedTimeMs,
    durationMs: kind === 'image' ? 0 : params.probe.durationMs,
    previewCompatibility: params.probe.previewCompatibility,
    status: 'ready' as const,
    ...(kind === 'image'
      ? { thumbnailPath: params.path }
      : params.thumbnailPath
        ? { thumbnailPath: params.thumbnailPath }
        : {}),
    ...(params.probe.video ? { video: params.probe.video } : {}),
    ...(params.probe.audio ? { audio: params.probe.audio } : {}),
  };

  const parsed = MediaAssetSchema.safeParse(candidate);
  if (!parsed.success) {
    return err(
      createAppError('VALIDATION_ERROR', 'Probed media could not be represented as a valid MediaAsset.', {
        userMessage: `Unsupported or incomplete metadata for "${extractFileName(params.path)}".`,
        recoverable: true,
        details: {
          issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        },
      }),
    );
  }

  return ok(parsed.data);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

