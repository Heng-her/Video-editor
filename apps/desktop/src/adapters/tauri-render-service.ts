import {
  ExportJobRequestSchema,
  type ExportJobRequest,
  type ExportVerificationResult,
  type JobProgressEvent,
  type RenderService,
} from '@videoforge/media-engine';
import { createAppError, err, hasPathTraversal, type JobId, type Result } from '@videoforge/shared';
import { cancelMediaTask, startExportJob, verifyExportFile } from '../ipc/tauri-commands.js';

/** Desktop RenderService delegating baseline video export and audio conversion to Rust FFmpeg. */
export class TauriRenderService implements RenderService {
  async startExport(
    request: ExportJobRequest,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<Result<ExportVerificationResult>> {
    const validated = ExportJobRequestSchema.safeParse(request);
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Export request failed schema validation.', {
          userMessage: 'Invalid export settings or file path.',
          recoverable: true,
          details: {
            issues: validated.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        }),
      );
    }

    return startExportJob(validated.data, onProgress);
  }

  async cancelExport(jobId: JobId): Promise<Result<void>> {
    return cancelMediaTask(jobId);
  }

  async verifyExportOutput(
    outputPath: string,
    expectedDurationMs?: number,
  ): Promise<Result<ExportVerificationResult>> {
    const trimmed = outputPath.trim();
    if (!trimmed || hasPathTraversal(trimmed)) {
      return err(
        createAppError('PATH_SECURITY_ERROR', 'Verification path is empty or contains traversal.', {
          userMessage: 'The exported output path failed security validation.',
          recoverable: false,
        }),
      );
    }

    return verifyExportFile(trimmed, expectedDurationMs);
  }
}

