import { Channel, invoke } from '@tauri-apps/api/core';
import {
  ProjectSummarySchema,
  parseAICapabilities,
  parseAudioDenoisePreviewResult,
  parseExportVerificationResult,
  parseFFmpegCapabilities,
  parseJobProgressEvent,
  parseMediaProbeResult,
  parseSubtitleGenerationResult,
  type AICapabilities,
  type AudioDenoiseExportRequest,
  type AudioDenoisePreviewRequest,
  type AudioDenoisePreviewResult,
  type ExportJobRequest,
  type ExportVerificationResult,
  type FFmpegCapabilities,
  type FileStats,
  type JobProgressEvent,
  type MediaProbeResult,
  type ProjectSummary,
  type ProxyRequest,
  type ProxyResult,
  type SubtitleGenerationRequest,
  type SubtitleGenerationResult,
  type ThumbnailRequest,
  type ThumbnailResult,
} from '@videoforge/media-engine';
import type { ProjectDocument } from '@videoforge/project-schema';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type JobId,
  type ProjectId,
  type Result,
} from '@videoforge/shared';

export interface MediaCacheDirs {
  readonly rootDir: string;
  readonly thumbnailsDir: string;
  readonly proxiesDir: string;
  readonly audioCleanDir?: string;
}

export interface KhmerPrototypePayload {
  readonly text: string;
  readonly fontSize: number;
  readonly bold: boolean;
  readonly textColorHex: string;
  readonly boxBackground: boolean;
  readonly alignment: 'top' | 'center' | 'bottom';
  readonly marginV: number;
  readonly fadeInMs: number;
  readonly fadeOutMs: number;
  readonly width: number;
  readonly height: number;
  readonly outputPath: string;
  readonly durationMs?: number;
  readonly captureAtMs?: number;
}

export interface KhmerPrototypeResult {
  readonly outputPath: string;
  readonly width: number;
  readonly height: number;
  readonly fileSizeBytes: number;
  readonly fontDirUsed: string;
  readonly assScript: string;
}

function isAppErrorLike(value: unknown): value is AppError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    'message' in value &&
    'userMessage' in value &&
    'recoverable' in value
  );
}

function normalizeInvokeError(error: unknown): AppError {
  if (isAppErrorLike(error)) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return createAppError('FFMPEG_EXECUTION_FAILED', message, {
    userMessage: message,
    recoverable: true,
  });
}

async function invokeTyped<T>(command: string, args?: Record<string, unknown>): Promise<Result<T>> {
  try {
    const response = await invoke<T>(command, args);
    return ok(response);
  } catch (error) {
    return err(normalizeInvokeError(error));
  }
}

/** Queries Rust startup/preflight FFmpeg & Khmer font capability diagnostics. */
export async function checkFFmpegCapabilities(): Promise<Result<FFmpegCapabilities>> {
  const raw = await invokeTyped<unknown>('check_ffmpeg_capabilities');
  if (!raw.ok) return raw;
  return parseFFmpegCapabilities(raw.value);
}

/** Resolves and initializes the managed cache directories for thumbnails and proxies. */
export async function getMediaCacheDirs(): Promise<Result<MediaCacheDirs>> {
  return invokeTyped<MediaCacheDirs>('get_media_cache_dirs');
}

/** Registers user-selected local media paths in Rust's runtime security scope. */
export async function authorizeMediaPaths(paths: readonly string[]): Promise<Result<string[]>> {
  return invokeTyped<string[]>('authorize_media_paths', { paths });
}

/** Checks safely whether a non-traversal file path exists on local disk. */
export async function checkFileExists(path: string): Promise<Result<boolean>> {
  return invokeTyped<boolean>('file_exists', { path });
}

/** Reads file size and modified timestamp for an authorized local file. */
export async function getFileStats(path: string): Promise<Result<FileStats>> {
  return invokeTyped<FileStats>('get_file_stats', { path });
}

/** Probes an authorized media file via Rust-managed FFprobe and validates the DTO. */
export async function probeMediaFile(sourcePath: string): Promise<Result<MediaProbeResult>> {
  const raw = await invokeTyped<unknown>('probe_media_file', { sourcePath });
  if (!raw.ok) return raw;
  return parseMediaProbeResult(raw.value);
}

/** Extracts a JPEG thumbnail into the managed cache directory without altering source media. */
export async function generateThumbnail(
  request: ThumbnailRequest,
): Promise<Result<ThumbnailResult>> {
  return invokeTyped<ThumbnailResult>('generate_thumbnail', {
    sourcePath: request.sourcePath,
    outputPath: request.outputPath,
    timestampMs: request.timestampMs,
    maxWidth: request.maxWidth,
  });
}

function createProgressChannel(onProgress?: (event: JobProgressEvent) => void): Channel<unknown> {
  const channel = new Channel<unknown>();
  if (onProgress) {
    channel.onmessage = (payload) => {
      const parsed = parseJobProgressEvent(payload);
      if (parsed.ok) {
        onProgress(parsed.value);
      }
    };
  }
  return channel;
}

/** Transcodes a lightweight seekable preview proxy inside the managed cache directory. */
export async function generateProxy(
  request: ProxyRequest,
  onProgress?: (event: JobProgressEvent) => void,
): Promise<Result<ProxyResult>> {
  const channel = createProgressChannel(onProgress);

  return invokeTyped<ProxyResult>('generate_proxy', {
    jobId: request.jobId,
    sourcePath: request.sourcePath,
    outputPath: request.outputPath,
    maxHeight: request.maxHeight,
    onEvent: channel,
  });
}

/** Requests cancellation and temporary file cleanup for an active Rust FFmpeg task. */
export async function cancelMediaTask(jobId: JobId): Promise<Result<void>> {
  return invokeTyped<void>('cancel_media_task', { jobId });
}

/** Lists saved `.vfproj.json` project summaries from desktop local storage. */
export async function listProjects(): Promise<Result<ProjectSummary[]>> {
  const raw = await invokeTyped<unknown>('list_projects');
  if (!raw.ok) return raw;
  if (!Array.isArray(raw.value)) {
    return err(
      createAppError('STORAGE_ERROR', 'list_projects did not return an array.', {
        userMessage: 'Failed to read saved project list.',
        recoverable: true,
      }),
    );
  }

  const summaries: ProjectSummary[] = [];
  for (const item of raw.value) {
    const parsed = ProjectSummarySchema.safeParse(item);
    if (parsed.success) {
      summaries.push(parsed.data);
    }
  }
  return ok(summaries);
}

/** Reads raw JSON of a saved project from desktop local storage. */
export async function loadProjectJson(projectId: ProjectId): Promise<Result<unknown>> {
  return invokeTyped<unknown>('load_project_json', { projectId });
}

/** Writes a validated ProjectDocument atomically to desktop local storage. */
export async function saveProjectJson(project: ProjectDocument): Promise<Result<void>> {
  return invokeTyped<void>('save_project_json', {
    projectId: project.id,
    document: project,
  });
}

/** Writes a crash-recovery autosave snapshot atomically to desktop local storage. */
export async function saveAutosaveJson(project: ProjectDocument): Promise<Result<void>> {
  return invokeTyped<void>('save_autosave_json', {
    projectId: project.id,
    document: project,
  });
}

/** Reads an autosave recovery JSON snapshot if one exists for the project. */
export async function loadRecoveryJson(projectId: ProjectId): Promise<Result<unknown | null>> {
  return invokeTyped<unknown | null>('load_recovery_json', { projectId });
}

/** Clears the autosave recovery file for a project once saved or dismissed. */
export async function clearProjectRecovery(projectId: ProjectId): Promise<Result<void>> {
  return invokeTyped<void>('clear_recovery', { projectId });
}

/** Deletes a saved project and any matching autosave recovery file. */
export async function deleteProjectStorage(projectId: ProjectId): Promise<Result<void>> {
  return invokeTyped<void>('delete_project', { projectId });
}

/** Renders a Khmer text PNG frame via Rust FFmpeg + libass + Noto Sans Khmer into cache. */
export async function renderKhmerPrototypeFrame(
  request: KhmerPrototypePayload,
): Promise<Result<KhmerPrototypeResult>> {
  return invokeTyped<KhmerPrototypeResult>('render_khmer_prototype_frame', { request });
}

/** Exports a short H.264 MP4 clip with burned-in Khmer ASS subtitles via FFmpeg libass. */
export async function exportKhmerPrototypeClip(
  jobId: JobId,
  request: KhmerPrototypePayload,
  onProgress?: (event: JobProgressEvent) => void,
): Promise<Result<KhmerPrototypeResult>> {
  const channel = createProgressChannel(onProgress);

  return invokeTyped<KhmerPrototypeResult>('export_khmer_prototype_clip', {
    jobId,
    request,
    onEvent: channel,
  });
}

/** Starts a verified baseline video export or video-to-audio conversion via Rust FFmpeg. */
export async function startExportJob(
  request: ExportJobRequest,
  onProgress: (event: JobProgressEvent) => void,
): Promise<Result<ExportVerificationResult>> {
  const channel = createProgressChannel(onProgress);
  const raw = await invokeTyped<unknown>('start_export', {
    request,
    onEvent: channel,
  });
  if (!raw.ok) return raw;
  return parseExportVerificationResult(raw.value);
}

/** Verifies an authorized exported file using Rust FFprobe stream & duration inspection. */
export async function verifyExportFile(
  outputPath: string,
  expectedDurationMs?: number,
): Promise<Result<ExportVerificationResult>> {
  const raw = await invokeTyped<unknown>('verify_export_output', {
    outputPath,
    expectedDurationMs,
  });
  if (!raw.ok) return raw;
  return parseExportVerificationResult(raw.value);
}

/** Checks Python AI subtitle engine availability, offline translation support, and CUDA. */
export async function checkAICapabilities(): Promise<Result<AICapabilities>> {
  const raw = await invokeTyped<unknown>('check_ai_capabilities');
  if (!raw.ok) return raw;
  return parseAICapabilities(raw.value);
}

/** Runs non-destructive speech-to-text & optional Khmer/English translation via Python Whisper. */
export async function generateSubtitlesJob(
  request: SubtitleGenerationRequest,
  onProgress: (event: JobProgressEvent) => void,
): Promise<Result<SubtitleGenerationResult>> {
  const channel = createProgressChannel(onProgress);
  const raw = await invokeTyped<unknown>('generate_subtitles', {
    request,
    onEvent: channel,
  });
  if (!raw.ok) return raw;
  return parseSubtitleGenerationResult(raw.value);
}

/** Atomically writes a generated `.srt` or `.txt` subtitle document to a user-selected path. */
export async function saveSubtitleTextFile(
  outputPath: string,
  content: string,
): Promise<Result<string>> {
  return invokeTyped<string>('save_subtitle_text_file', {
    outputPath,
    content,
  });
}

/** Generates a cached denoised WAV preview via RNNoise, DeepFilterNet3, or FFmpeg FFT. */
export async function previewNoiseReduction(
  request: AudioDenoisePreviewRequest,
  onProgress?: (event: JobProgressEvent) => void,
): Promise<Result<AudioDenoisePreviewResult>> {
  const channel = createProgressChannel(onProgress);
  const raw = await invokeTyped<unknown>('preview_noise_reduction', {
    request,
    onEvent: channel,
  });
  if (!raw.ok) return raw;
  return parseAudioDenoisePreviewResult(raw.value);
}

/** Exports a standalone clean audio or video file with denoised audio, leaving source untouched. */
export async function exportNoiseReducedMedia(
  request: AudioDenoiseExportRequest,
  onProgress?: (event: JobProgressEvent) => void,
): Promise<Result<ExportVerificationResult>> {
  const channel = createProgressChannel(onProgress);
  const raw = await invokeTyped<unknown>('export_noise_reduced_media', {
    request,
    onEvent: channel,
  });
  if (!raw.ok) return raw;
  return parseExportVerificationResult(raw.value);
}
