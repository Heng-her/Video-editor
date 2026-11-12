import type { ExportContainerFormat, ProjectDocument } from '@videoforge/project-schema';
import type { JobId, ProjectId, Result } from '@videoforge/shared';
import type {
  AICapabilities,
  AudioDenoiseExportRequest,
  AudioDenoisePreviewRequest,
  AudioDenoisePreviewResult,
  ExportJobRequest,
  ExportVerificationResult,
  FFmpegCapabilities,
  FileStats,
  JobProgressEvent,
  MediaProbeResult,
  ProjectSummary,
  ProxyRequest,
  ProxyResult,
  SubtitleGenerationRequest,
  SubtitleGenerationResult,
  ThumbnailRequest,
  ThumbnailResult,
} from './contracts.js';

/** Platform-agnostic filesystem and media URL provider. */
export interface FileSystemProvider {
  pickMediaFiles(options?: { readonly multiple?: boolean }): Promise<Result<string[]>>;
  pickExportSavePath(options: {
    readonly defaultFileName: string;
    readonly format: ExportContainerFormat;
  }): Promise<Result<string | null>>;
  pickTextSavePath?(options: {
    readonly defaultFileName: string;
    readonly extension: 'srt' | 'txt';
    readonly filterLabel: string;
  }): Promise<Result<string | null>>;
  pickDenoisedSavePath?(options: {
    readonly defaultFileName: string;
    readonly extension: string;
    readonly filterLabel: string;
  }): Promise<Result<string | null>>;
  writeTextFile?(outputPath: string, content: string): Promise<Result<string>>;
  exists(path: string): Promise<Result<boolean>>;
  getFileStats(path: string): Promise<Result<FileStats>>;
  toPreviewUrl(localPath: string): string;
}

/** Platform-agnostic media probing, thumbnail, and proxy generator. */
export interface MediaProcessor {
  checkCapabilities(): Promise<Result<FFmpegCapabilities>>;
  probeMedia(sourcePath: string): Promise<Result<MediaProbeResult>>;
  generateThumbnail(request: ThumbnailRequest): Promise<Result<ThumbnailResult>>;
  generateProxy(
    request: ProxyRequest,
    onProgress?: (event: JobProgressEvent) => void,
  ): Promise<Result<ProxyResult>>;
  denoiseAudioPreview?(
    request: AudioDenoisePreviewRequest,
    onProgress?: (event: JobProgressEvent) => void,
  ): Promise<Result<AudioDenoisePreviewResult>>;
  exportDenoisedMedia?(
    request: AudioDenoiseExportRequest,
    onProgress?: (event: JobProgressEvent) => void,
  ): Promise<Result<ExportVerificationResult>>;
  cancelTask(jobId: JobId): Promise<Result<void>>;
}

/** Platform-agnostic video/audio export and output verification service. */
export interface RenderService {
  startExport(
    request: ExportJobRequest,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<Result<ExportVerificationResult>>;
  cancelExport(jobId: JobId): Promise<Result<void>>;
  verifyExportOutput(
    outputPath: string,
    expectedDurationMs?: number,
  ): Promise<Result<ExportVerificationResult>>;
}

/** Platform-agnostic versioned project persistence and crash-recovery store. */
export interface ProjectStorage {
  listProjects(): Promise<Result<ProjectSummary[]>>;
  createProject(name: string): Promise<Result<ProjectDocument>>;
  loadProject(projectId: ProjectId): Promise<Result<ProjectDocument>>;
  saveProject(project: ProjectDocument): Promise<Result<void>>;
  saveAutosave(project: ProjectDocument): Promise<Result<void>>;
  loadRecovery(projectId: ProjectId): Promise<Result<ProjectDocument | null>>;
  clearRecovery(projectId: ProjectId): Promise<Result<void>>;
  renameProject(projectId: ProjectId, newName: string): Promise<Result<ProjectDocument>>;
  duplicateProject(projectId: ProjectId, newName: string): Promise<Result<ProjectDocument>>;
  deleteProject(projectId: ProjectId): Promise<Result<void>>;
}

/** Platform-agnostic AI processing service (speech-to-text subtitles and translation). */
export interface AIProcessingService {
  isAvailable(): Promise<Result<boolean>>;
  checkCapabilities(): Promise<Result<AICapabilities>>;
  generateSubtitles(
    request: SubtitleGenerationRequest,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<Result<SubtitleGenerationResult>>;
  cancelTask(jobId: JobId): Promise<Result<void>>;
}

/** Unified dependency-injection bundle provided by apps/desktop or apps/web at startup. */
export interface PlatformServices {
  readonly fileSystem: FileSystemProvider;
  readonly mediaProcessor: MediaProcessor;
  readonly renderService: RenderService;
  readonly projectStorage: ProjectStorage;
  readonly aiService?: AIProcessingService;
}

