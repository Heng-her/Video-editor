import type {
  ExportJobRequest,
  ExportVerificationResult,
  JobProgressEvent,
  PlatformServices,
  RenderService,
} from '@videoforge/media-engine';
import { createAppError, err, type JobId, type Result } from '@videoforge/shared';
import { TauriFileSystemProvider } from '../adapters/tauri-filesystem.js';
import { TauriMediaProcessor } from '../adapters/tauri-media-processor.js';
import { TauriProjectStorage } from '../adapters/tauri-project-storage.js';

class PlaceholderDesktopRenderService implements RenderService {
  async startExport(
    _request: ExportJobRequest,
    _onProgress: (event: JobProgressEvent) => void,
  ): Promise<Result<ExportVerificationResult>> {
    return err(
      createAppError('UNSUPPORTED_FORMAT', 'Export pipeline is scheduled for Task 1.7.', {
        userMessage: 'Video export will be enabled in the next milestone (Task 1.7).',
        recoverable: true,
      }),
    );
  }

  async cancelExport(_jobId: JobId): Promise<Result<void>> {
    return err(
      createAppError('UNSUPPORTED_FORMAT', 'No active export service is configured yet.', {
        recoverable: true,
      }),
    );
  }

  async verifyExportOutput(_outputPath: string): Promise<Result<ExportVerificationResult>> {
    return err(
      createAppError('UNSUPPORTED_FORMAT', 'Export verification is scheduled for Task 1.7.', {
        recoverable: true,
      }),
    );
  }
}

/** Builds the Desktop PlatformServices bundle backed by Tauri native adapters. */
export function createDesktopPlatformServices(): PlatformServices {
  return {
    fileSystem: new TauriFileSystemProvider(),
    mediaProcessor: new TauriMediaProcessor(),
    projectStorage: new TauriProjectStorage(),
    renderService: new PlaceholderDesktopRenderService(),
  };
}

