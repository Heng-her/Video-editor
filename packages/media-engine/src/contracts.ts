import {
  ExportSettingsSchema,
  MediaAudioMetadataSchema,
  MediaVideoMetadataSchema,
  PreviewCompatibilitySchema,
  ProjectDocumentSchema,
  SubtitleCueSchema,
  SubtitleDisplayModeSchema,
  SubtitleLanguageSchema,
  SubtitleTargetLanguageSchema,
  SubtitleTranslationProviderSchema,
  WhisperModelSizeSchema,
  isoDatetimeSchema,
  nonNegativeIntMsSchema,
  projectIdSchema,
  safeLocalPathSchema,
} from '@videoforge/project-schema';
import {
  createAppError,
  err,
  hasPathTraversal,
  ok,
  toJobId,
  type AppError,
  type JobId,
  type Result,
} from '@videoforge/shared';
import { z } from 'zod';

const jobIdSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value) => toJobId(value));

export const FFmpegCapabilitiesSchema = z.object({
  ffmpegAvailable: z.boolean(),
  ffprobeAvailable: z.boolean(),
  ffmpegVersion: z.string().trim().min(1).optional(),
  availableVideoEncoders: z.array(z.string().trim().min(1)),
  hasLibass: z.boolean(),
  hasKhmerFontSupport: z.boolean(),
  hasRnnoiseModel: z.boolean().default(false),
  issues: z.array(z.string()),
});
export type FFmpegCapabilities = z.infer<typeof FFmpegCapabilitiesSchema>;

export const MediaProbeResultSchema = z.object({
  path: safeLocalPathSchema,
  fileSizeBytes: z.number().int().nonnegative(),
  modifiedTimeMs: nonNegativeIntMsSchema,
  formatName: z.string().trim().min(1),
  durationMs: nonNegativeIntMsSchema,
  previewCompatibility: PreviewCompatibilitySchema,
  video: MediaVideoMetadataSchema.optional(),
  audio: MediaAudioMetadataSchema.optional(),
});
export type MediaProbeResult = z.infer<typeof MediaProbeResultSchema>;

export const ThumbnailRequestSchema = z.object({
  sourcePath: safeLocalPathSchema,
  outputPath: safeLocalPathSchema,
  timestampMs: nonNegativeIntMsSchema,
  maxWidth: z.number().int().positive().max(1920).default(320),
});
export type ThumbnailRequest = z.infer<typeof ThumbnailRequestSchema>;

export interface ThumbnailResult {
  readonly outputPath: string;
  readonly width: number;
  readonly height: number;
}

export const ProxyRequestSchema = z.object({
  jobId: jobIdSchema,
  sourcePath: safeLocalPathSchema,
  outputPath: safeLocalPathSchema,
  maxHeight: z.number().int().positive().max(2160).default(1080),
});
export type ProxyRequest = z.infer<typeof ProxyRequestSchema>;

export interface ProxyResult {
  readonly outputPath: string;
  readonly width: number;
  readonly height: number;
  readonly codec: string;
}

export const ProgressStageSchema = z.enum([
  'preparing',
  'probing',
  'proxying',
  'transcribing',
  'translating',
  'denoising',
  'rendering',
  'verifying',
  'completed',
  'cancelled',
  'failed',
]);
export type ProgressStage = z.infer<typeof ProgressStageSchema>;

export const JobProgressEventSchema = z.object({
  jobId: jobIdSchema,
  stage: ProgressStageSchema,
  percent: z.number().min(0).max(100),
  processedMs: nonNegativeIntMsSchema,
  totalMs: nonNegativeIntMsSchema,
  etaSeconds: z.number().nonnegative().optional(),
  fps: z.number().nonnegative().optional(),
  speed: z.number().nonnegative().optional(),
  outputBytes: z.number().int().nonnegative().optional(),
  message: z.string().optional(),
});
export type JobProgressEvent = z.infer<typeof JobProgressEventSchema>;

export const ExportJobRequestSchema = z.object({
  jobId: jobIdSchema,
  project: ProjectDocumentSchema,
  outputPath: safeLocalPathSchema,
  settings: ExportSettingsSchema.optional(),
  subtitleCues: z.array(SubtitleCueSchema).optional(),
  subtitleDisplayMode: SubtitleDisplayModeSchema.optional(),
});
export type ExportJobRequest = z.infer<typeof ExportJobRequestSchema>;

export const ExportVerificationResultSchema = z.object({
  outputPath: safeLocalPathSchema,
  fileSizeBytes: z.number().int().positive(),
  durationMs: nonNegativeIntMsSchema,
  encoderUsed: z.string().trim().min(1),
  usedHardwareFallback: z.boolean(),
  verified: z.literal(true),
});
export type ExportVerificationResult = z.infer<typeof ExportVerificationResultSchema>;

export const ProjectSummarySchema = z.object({
  id: projectIdSchema,
  name: z.string().trim().min(1),
  location: safeLocalPathSchema,
  updatedAtIso: isoDatetimeSchema,
  hasRecovery: z.boolean(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export interface ExportJobHandle {
  readonly jobId: JobId;
  cancel(): Promise<Result<void>>;
}

export interface FileStats {
  readonly sizeBytes: number;
  readonly modifiedTimeMs: number;
}

function parseWithSchema<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  raw: unknown,
  label: string,
): Result<T, AppError> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return err(
      createAppError('VALIDATION_ERROR', `${label} failed runtime validation.`, {
        userMessage: `Received invalid ${label} data from media engine.`,
        recoverable: true,
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      }),
    );
  }
  return ok(parsed.data);
}

/** Validates an untrusted FFprobe result object returned across IPC/API boundaries. */
export function parseMediaProbeResult(raw: unknown): Result<MediaProbeResult, AppError> {
  if (typeof raw === 'object' && raw !== null && 'path' in raw) {
    const maybePath = raw.path;
    if (typeof maybePath === 'string' && hasPathTraversal(maybePath)) {
      return err(
        createAppError('PATH_SECURITY_ERROR', 'Probe path contains unsafe traversal.', {
          recoverable: false,
        }),
      );
    }
  }
  return parseWithSchema(MediaProbeResultSchema, raw, 'MediaProbeResult');
}

/** Validates an untrusted FFmpegCapabilities payload. */
export function parseFFmpegCapabilities(raw: unknown): Result<FFmpegCapabilities, AppError> {
  return parseWithSchema(FFmpegCapabilitiesSchema, raw, 'FFmpegCapabilities');
}

/** Validates an untrusted JobProgressEvent payload. */
export function parseJobProgressEvent(raw: unknown): Result<JobProgressEvent, AppError> {
  return parseWithSchema(JobProgressEventSchema, raw, 'JobProgressEvent');
}

/** Validates an untrusted ExportVerificationResult payload. */
export function parseExportVerificationResult(
  raw: unknown,
): Result<ExportVerificationResult, AppError> {
  return parseWithSchema(ExportVerificationResultSchema, raw, 'ExportVerificationResult');
}

export const AICapabilitiesSchema = z.object({
  pythonAvailable: z.boolean(),
  pythonVersion: z.string().trim().min(1).optional(),
  fasterWhisperAvailable: z.boolean(),
  offlineTranslationAvailable: z.boolean(),
  deepFilterNetAvailable: z.boolean().default(false),
  cudaAvailable: z.boolean(),
  modelCacheDir: safeLocalPathSchema.optional(),
  cachedModels: z.array(z.string()),
  issues: z.array(z.string()),
});
export type AICapabilities = z.infer<typeof AICapabilitiesSchema>;

export const SubtitleGenerationRequestSchema = z.object({
  jobId: jobIdSchema,
  sourcePath: safeLocalPathSchema,
  sourceLanguage: SubtitleLanguageSchema.default('auto'),
  targetLanguage: SubtitleTargetLanguageSchema.default('same'),
  whisperModel: WhisperModelSizeSchema.default('small'),
  translationProvider: SubtitleTranslationProviderSchema.default('none'),
  geminiApiKey: z.string().trim().min(1).optional(),
});
export type SubtitleGenerationRequest = z.infer<typeof SubtitleGenerationRequestSchema>;

export const SubtitleGenerationResultSchema = z.object({
  detectedLanguage: z.string().trim().min(1),
  sourceLanguage: SubtitleLanguageSchema,
  targetLanguage: SubtitleTargetLanguageSchema,
  modelUsed: z.string().trim().min(1),
  translationProvider: SubtitleTranslationProviderSchema,
  cues: z.array(SubtitleCueSchema),
  fullText: z.string(),
  translatedFullText: z.string().optional(),
  warnings: z.array(z.string()).default([]),
});
export type SubtitleGenerationResult = z.infer<typeof SubtitleGenerationResultSchema>;

/** Validates an untrusted AICapabilities payload returned across IPC boundaries. */
export function parseAICapabilities(raw: unknown): Result<AICapabilities, AppError> {
  return parseWithSchema(AICapabilitiesSchema, raw, 'AICapabilities');
}

/** Validates an untrusted SubtitleGenerationResult payload returned across IPC boundaries. */
export function parseSubtitleGenerationResult(
  raw: unknown,
): Result<SubtitleGenerationResult, AppError> {
  return parseWithSchema(SubtitleGenerationResultSchema, raw, 'SubtitleGenerationResult');
}

export const NoiseReductionEngineSchema = z.enum(['rnnoise', 'ffmpeg-fft', 'deepfilternet']);
export type NoiseReductionEngine = z.infer<typeof NoiseReductionEngineSchema>;

export const AudioDenoiseOptionsSchema = z.object({
  engine: NoiseReductionEngineSchema.default('rnnoise'),
  strengthPercent: z.number().int().min(0).max(100).default(75),
  reduceWindNoise: z.boolean().default(true),
  normalizeVolume: z.boolean().default(false),
  gainDb: z.number().finite().min(-12).max(12).default(0),
  preserveSampleRate: z.boolean().default(true),
});
export type AudioDenoiseOptions = z.infer<typeof AudioDenoiseOptionsSchema>;

export const AudioDenoisePreviewRequestSchema = z.object({
  jobId: jobIdSchema,
  sourcePath: safeLocalPathSchema,
  outputPath: safeLocalPathSchema,
  options: AudioDenoiseOptionsSchema,
});
export type AudioDenoisePreviewRequest = z.infer<typeof AudioDenoisePreviewRequestSchema>;

export const AudioDenoisePreviewResultSchema = z.object({
  outputPath: safeLocalPathSchema,
  engineUsed: NoiseReductionEngineSchema,
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive(),
  durationMs: nonNegativeIntMsSchema,
  warnings: z.array(z.string()).default([]),
});
export type AudioDenoisePreviewResult = z.infer<typeof AudioDenoisePreviewResultSchema>;

export const AudioDenoiseExportRequestSchema = z.object({
  jobId: jobIdSchema,
  sourcePath: safeLocalPathSchema,
  outputPath: safeLocalPathSchema,
  options: AudioDenoiseOptionsSchema,
});
export type AudioDenoiseExportRequest = z.infer<typeof AudioDenoiseExportRequestSchema>;

/** Validates an untrusted AudioDenoisePreviewResult payload returned across IPC boundaries. */
export function parseAudioDenoisePreviewResult(
  raw: unknown,
): Result<AudioDenoisePreviewResult, AppError> {
  return parseWithSchema(AudioDenoisePreviewResultSchema, raw, 'AudioDenoisePreviewResult');
}
