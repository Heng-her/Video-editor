import {
  ProxyRequestSchema,
  ThumbnailRequestSchema,
  type FFmpegCapabilities,
  type JobProgressEvent,
  type MediaProbeResult,
  type MediaProcessor,
  type ProxyRequest,
  type ProxyResult,
  type ThumbnailRequest,
  type ThumbnailResult,
} from '@videoforge/media-engine';
import { createAppError, err, type JobId, type Result } from '@videoforge/shared';
import {
  cancelMediaTask,
  checkFFmpegCapabilities,
  generateProxy as invokeGenerateProxy,
  generateThumbnail as invokeGenerateThumbnail,
  probeMediaFile,
} from '../ipc/tauri-commands.js';

/** Desktop MediaProcessor delegating FFprobe/FFmpeg work exclusively to Rust IPC. */
export class TauriMediaProcessor implements MediaProcessor {
  async checkCapabilities(): Promise<Result<FFmpegCapabilities>> {
    return checkFFmpegCapabilities();
  }

  async probeMedia(sourcePath: string): Promise<Result<MediaProbeResult>> {
    return probeMediaFile(sourcePath);
  }

  async generateThumbnail(request: ThumbnailRequest): Promise<Result<ThumbnailResult>> {
    const validated = ThumbnailRequestSchema.safeParse(request);
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Invalid thumbnail request parameters.', {
          userMessage: 'Thumbnail generation request failed validation.',
          recoverable: true,
        }),
      );
    }
    return invokeGenerateThumbnail(validated.data);
  }

  async generateProxy(
    request: ProxyRequest,
    onProgress?: (event: JobProgressEvent) => void,
  ): Promise<Result<ProxyResult>> {
    const validated = ProxyRequestSchema.safeParse(request);
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Invalid proxy request parameters.', {
          userMessage: 'Proxy generation request failed validation.',
          recoverable: true,
        }),
      );
    }
    return invokeGenerateProxy(validated.data, onProgress);
  }

  async cancelTask(jobId: JobId): Promise<Result<void>> {
    return cancelMediaTask(jobId);
  }
}

