import {
  SubtitleGenerationRequestSchema,
  type AICapabilities,
  type AIProcessingService,
  type JobProgressEvent,
  type SubtitleGenerationRequest,
  type SubtitleGenerationResult,
} from '@videoforge/media-engine';
import { createAppError, err, hasPathTraversal, ok, type JobId, type Result } from '@videoforge/shared';
import {
  cancelMediaTask,
  checkAICapabilities,
  generateSubtitlesJob,
} from '../ipc/tauri-commands.js';

/** Desktop AIProcessingService backed by isolated Python Whisper & NLLB-200 over Tauri IPC. */
export class TauriAIProcessingService implements AIProcessingService {
  async isAvailable(): Promise<Result<boolean>> {
    const caps = await this.checkCapabilities();
    if (!caps.ok) return caps;
    return ok(caps.value.pythonAvailable && caps.value.fasterWhisperAvailable);
  }

  async checkCapabilities(): Promise<Result<AICapabilities>> {
    return checkAICapabilities();
  }

  async generateSubtitles(
    request: SubtitleGenerationRequest,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<Result<SubtitleGenerationResult>> {
    if (hasPathTraversal(request.sourcePath)) {
      return err(
        createAppError('PATH_SECURITY_ERROR', 'Subtitle source path contains unsafe traversal.', {
          userMessage: 'The selected media file path failed security validation.',
          recoverable: false,
        }),
      );
    }

    const validated = SubtitleGenerationRequestSchema.safeParse(request);
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Subtitle request failed schema validation.', {
          userMessage: 'Invalid subtitle language or model configuration.',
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

    return generateSubtitlesJob(validated.data, onProgress);
  }

  async cancelTask(jobId: JobId): Promise<Result<void>> {
    return cancelMediaTask(jobId);
  }
}

