import {
  AudioExportFormatSchema,
  type AudioExportFormat,
  type ExportContainerFormat,
  type ExportSettings,
  type MediaAsset,
  type ResolutionPreset,
} from '@videoforge/project-schema';
import { createAppError, type AppError } from '@videoforge/shared';

const AUDIO_EXPORT_FORMAT_SET: ReadonlySet<string> = new Set(AudioExportFormatSchema.options);

/** Returns true when the export format produces an audio-only file (MP3/WAV/AAC/FLAC/M4A). */
export function isAudioExportFormat(format: ExportContainerFormat): format is AudioExportFormat {
  return AUDIO_EXPORT_FORMAT_SET.has(format);
}

const PRESET_SHORT_SIDE_PX: Readonly<Record<Exclude<ResolutionPreset, 'source' | 'custom'>, number>> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

export interface EvaluatedExportResolution {
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly isUpscaled: boolean;
  readonly warning?: string;
}

export interface ResolvedPreviewSource {
  readonly path: string;
  readonly source: 'proxy' | 'original';
}

function toEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

/**
 * Computes target export dimensions while preserving source aspect ratio by default
 * and warning whenever the requested preset upscales beyond source dimensions.
 */
export function evaluateExportResolution(params: {
  readonly settings: ExportSettings;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}): EvaluatedExportResolution {
  const { settings, sourceWidth, sourceHeight } = params;
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new RangeError('Source dimensions must be positive numbers.');
  }

  let targetWidth: number;
  let targetHeight: number;

  if (settings.resolutionPreset === 'source') {
    targetWidth = toEvenDimension(sourceWidth);
    targetHeight = toEvenDimension(sourceHeight);
  } else if (settings.resolutionPreset === 'custom') {
    targetWidth = toEvenDimension(settings.customWidth ?? sourceWidth);
    targetHeight = toEvenDimension(settings.customHeight ?? sourceHeight);
  } else {
    const targetShortSide = PRESET_SHORT_SIDE_PX[settings.resolutionPreset];
    if (sourceWidth >= sourceHeight) {
      targetHeight = targetShortSide;
      targetWidth = toEvenDimension((targetShortSide * sourceWidth) / sourceHeight);
    } else {
      targetWidth = targetShortSide;
      targetHeight = toEvenDimension((targetShortSide * sourceHeight) / sourceWidth);
    }
  }

  const isUpscaled = targetWidth > sourceWidth || targetHeight > sourceHeight;
  if (!isUpscaled) {
    return { targetWidth, targetHeight, isUpscaled: false };
  }

  return {
    targetWidth,
    targetHeight,
    isUpscaled: true,
    warning: `Export resolution (${targetWidth}x${targetHeight}) exceeds source resolution (${sourceWidth}x${sourceHeight}) and will upscale without adding real detail.`,
  };
}

/**
 * Resolves the best local path for streaming preview without modifying or loading
 * full files into JS memory: prefers an existing ready proxy over original media.
 */
export function resolvePreviewSource(
  asset: Pick<MediaAsset, 'status' | 'originalPath' | 'previewCompatibility' | 'proxy'>,
): ResolvedPreviewSource | null {
  if (asset.status === 'missing' || asset.status === 'error') {
    return null;
  }

  if (asset.proxy?.path) {
    return { path: asset.proxy.path, source: 'proxy' };
  }

  if (asset.previewCompatibility === 'proxy-required') {
    return null;
  }

  return { path: asset.originalPath, source: 'original' };
}

/** Maps raw FFmpeg stderr diagnostics to structured, user-friendly AppErrors. */
export function mapFFmpegStderrToAppError(stderr: string): AppError {
  const normalized = stderr.toLowerCase();

  if (normalized.includes('no such file or directory') || normalized.includes('does not exist')) {
    return createAppError('NOT_FOUND', stderr.trim(), {
      userMessage: 'Source or output media file could not be found.',
      recoverable: true,
    });
  }

  if (normalized.includes('permission denied')) {
    return createAppError('PERMISSION_DENIED', stderr.trim(), {
      userMessage: 'Permission denied while reading or writing the media file.',
      recoverable: true,
    });
  }

  if (
    normalized.includes('nvenc') ||
    normalized.includes('cannot load nvcuda') ||
    normalized.includes('no capable devices found')
  ) {
    return createAppError('FFMPEG_EXECUTION_FAILED', stderr.trim(), {
      userMessage: 'Hardware GPU encoding is unavailable; falling back to CPU libx264 is recommended.',
      recoverable: true,
    });
  }

  if (normalized.includes('no such filter') && normalized.includes('ass')) {
    return createAppError('UNSUPPORTED_FORMAT', stderr.trim(), {
      userMessage: 'This FFmpeg build lacks libass subtitle/Khmer text rendering support.',
      recoverable: false,
    });
  }

  if (normalized.includes('invalid data found when processing input')) {
    return createAppError('MEDIA_PROBE_FAILED', stderr.trim(), {
      userMessage: 'The selected media file appears corrupted or uses an unsupported format.',
      recoverable: false,
    });
  }

  return createAppError('FFMPEG_EXECUTION_FAILED', stderr.trim() || 'FFmpeg execution failed.', {
    userMessage: 'Media processing failed while running FFmpeg.',
    recoverable: true,
  });
}

