import {
  buildPlainTextDocument,
  buildSrtDocument,
  isAudioExportFormat,
  resolvePreviewSource,
  type AICapabilities,
  type AudioDenoiseOptions,
  type AudioDenoisePreviewResult,
  type ExportVerificationResult,
  type FFmpegCapabilities,
  type JobProgressEvent,
  type PlatformServices,
  type ProjectSummary,
  type ResolvedPreviewSource,
} from '@videoforge/media-engine';
import type {
  AssetSubtitleSet,
  ExportContainerFormat,
  ExportSettings,
  MediaAsset,
  ProjectDocument,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleLanguage,
  SubtitleTargetLanguage,
  SubtitleTranslationProvider,
  WhisperModelSize,
} from '@videoforge/project-schema';
import {
  createAppError,
  err,
  pathsEqualNormalized,
  toClipId,
  toJobId,
  toTrackId,
  type AppError,
  type AssetId,
  type JobId,
  type ProjectId,
  type Result,
} from '@videoforge/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { getMediaCacheDirs, type MediaCacheDirs } from '../ipc/tauri-commands.js';
import { buildMediaAssetFromProbe, createAssetId, joinCacheFilePath } from '../services/media-asset-factory.js';
import { createDesktopPlatformServices } from '../services/platform-services.js';

export type CacheDirsResolver = () => Promise<Result<MediaCacheDirs>>;

export interface WorkspacePreviewState {
  readonly asset: MediaAsset;
  readonly resolved: ResolvedPreviewSource | null;
  readonly previewUrl: string | null;
}

function createUniqueJobId(prefix: string): JobId {
  const token =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 10)
      : `${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
  return toJobId(`${prefix}_${token}`);
}

export const useEditorWorkspaceStore = defineStore('editorWorkspace', () => {
  let services: PlatformServices | null = null;
  let resolveCacheDirs: CacheDirsResolver = getMediaCacheDirs;

  const capabilities = ref<FFmpegCapabilities | null>(null);
  const aiCapabilities = ref<AICapabilities | null>(null);
  const cacheDirs = ref<MediaCacheDirs | null>(null);
  const projects = ref<ProjectSummary[]>([]);
  const activeProject = ref<ProjectDocument | null>(null);
  const recoveryCandidate = ref<ProjectDocument | null>(null);
  const selectedAssetId = ref<AssetId | null>(null);
  const proxyJobs = ref<Record<string, JobProgressEvent>>({});
  const activeJobIdByAsset = ref<Record<string, JobId>>({});

  const isInitializing = ref(false);
  const isImporting = ref(false);
  const isSaving = ref(false);
  const hasUnsavedChanges = ref(false);
  const lastSavedAtIso = ref<string | null>(null);
  const statusMessage = ref('Ready');
  const errorBanner = ref<AppError | null>(null);
  const isProjectHubOpen = ref(false);
  const isKhmerLabOpen = ref(false);
  const isExportDialogOpen = ref(false);
  const exportDialogMode = ref<'video' | 'audio'>('video');
  const exportTargetAssetId = ref<AssetId | null>(null);
  const exportPreferBurnSubtitles = ref(false);
  const exportProgress = ref<JobProgressEvent | null>(null);
  const activeExportJobId = ref<JobId | null>(null);
  const lastExportResult = ref<ExportVerificationResult | null>(null);
  const exportError = ref<AppError | null>(null);

  const isSubtitleDialogOpen = ref(false);
  const subtitleTargetAssetId = ref<AssetId | null>(null);
  const subtitleProgress = ref<JobProgressEvent | null>(null);
  const activeSubtitleJobId = ref<JobId | null>(null);
  const subtitleError = ref<AppError | null>(null);
  const lastSubtitleWarnings = ref<string[]>([]);
  const previewSubtitleMode = ref<'off' | SubtitleDisplayMode>('bilingual');

  const isAudioStudioOpen = ref(false);
  const audioStudioAssetId = ref<AssetId | null>(null);
  const audioDenoiseProgress = ref<JobProgressEvent | null>(null);
  const activeAudioDenoiseJobId = ref<JobId | null>(null);
  const audioDenoiseError = ref<AppError | null>(null);
  const audioDenoiseExportResult = ref<ExportVerificationResult | null>(null);
  const cleanedAudioPreviewByAsset = ref<Record<string, AudioDenoisePreviewResult>>({});
  const cleanedPreviewVersionByAsset = ref<Record<string, number>>({});

  const selectedAsset = computed<MediaAsset | null>(() => {
    const project = activeProject.value;
    if (!project || !selectedAssetId.value) return null;
    return project.assets.find((item) => item.id === selectedAssetId.value) ?? null;
  });

  const selectedPreview = computed<WorkspacePreviewState | null>(() => {
    const asset = selectedAsset.value;
    if (!asset) return null;
    const resolved = resolvePreviewSource(asset);
    const activeServices = getServices();
    return {
      asset,
      resolved,
      previewUrl: resolved ? activeServices.fileSystem.toPreviewUrl(resolved.path) : null,
    };
  });

  const activeProxyJobCount = computed(() => Object.keys(activeJobIdByAsset.value).length);
  const isExporting = computed(() => activeExportJobId.value !== null);

  const isFfmpegReady = computed(
    () => Boolean(capabilities.value?.ffmpegAvailable && capabilities.value?.ffprobeAvailable),
  );

  const isKhmerTypographyReady = computed(
    () => Boolean(capabilities.value?.hasLibass && capabilities.value?.hasKhmerFontSupport),
  );

  const isAiSubtitleReady = computed(
    () => Boolean(aiCapabilities.value?.pythonAvailable && aiCapabilities.value?.fasterWhisperAvailable),
  );

  const isGeneratingSubtitles = computed(() => activeSubtitleJobId.value !== null);

  const isCleaningAudio = computed(() => activeAudioDenoiseJobId.value !== null);

  const isRnnoiseReady = computed(() => Boolean(capabilities.value?.hasRnnoiseModel));

  const isDeepFilterNetReady = computed(
    () => Boolean(aiCapabilities.value?.pythonAvailable && aiCapabilities.value?.deepFilterNetAvailable),
  );

  const activeAssetSubtitles = computed<AssetSubtitleSet | null>(() => {
    const project = activeProject.value;
    const id = selectedAssetId.value;
    if (!project || !id) return null;
    return project.subtitlesByAsset?.[id] ?? null;
  });

  function getServices(): PlatformServices {
    if (!services) {
      services = createDesktopPlatformServices();
    }
    return services;
  }

  function clearError(): void {
    errorBanner.value = null;
  }

  function selectAsset(assetId: AssetId | null): void {
    selectedAssetId.value = assetId;
  }

  function openProjectHub(open: boolean): void {
    isProjectHubOpen.value = open;
  }

  function openKhmerLab(open: boolean): void {
    isKhmerLabOpen.value = open;
  }

  function openExportDialog(options?: {
    readonly mode?: 'video' | 'audio';
    readonly assetId?: AssetId;
    readonly burnSubtitles?: boolean;
  }): void {
    const project = activeProject.value;
    const readyAssets = project?.assets.filter((item) => item.status !== 'missing') ?? [];
    const requestedAsset = options?.assetId
      ? readyAssets.find((item) => item.id === options.assetId)
      : undefined;
    const selectedReady = selectedAssetId.value
      ? readyAssets.find((item) => item.id === selectedAssetId.value)
      : undefined;
    const fallbackAsset = requestedAsset ?? selectedReady ?? readyAssets[0] ?? null;

    if (fallbackAsset) {
      exportTargetAssetId.value = fallbackAsset.id;
    } else {
      exportTargetAssetId.value = null;
    }

    if (options?.mode) {
      exportDialogMode.value = options.mode;
    } else if (fallbackAsset?.kind === 'audio') {
      exportDialogMode.value = 'audio';
    } else {
      exportDialogMode.value = 'video';
    }

    exportPreferBurnSubtitles.value = Boolean(options?.burnSubtitles);

    if (!isExporting.value) {
      exportError.value = null;
      exportProgress.value = null;
      lastExportResult.value = null;
    }
    isExportDialogOpen.value = true;
  }

  function closeExportDialog(): void {
    isExportDialogOpen.value = false;
  }

  function suggestExportDefaultName(asset: MediaAsset, mode: 'video' | 'audio'): string {
    const dotIndex = asset.name.lastIndexOf('.');
    const baseName = dotIndex > 0 ? asset.name.slice(0, dotIndex) : asset.name;
    return mode === 'audio' ? `${baseName}_audio` : `${baseName}_export`;
  }

  function buildBaselineExportSnapshot(
    project: ProjectDocument,
    asset: MediaAsset,
  ): ProjectDocument {
    const isImage = asset.kind === 'image';
    const isAudio = asset.kind === 'audio';
    const targetTrackKind: 'video' | 'audio' = isAudio ? 'audio' : 'video';
    const targetClipDuration = isImage ? 5000 : Math.max(1, asset.durationMs);
    const sourceOutMs = isImage ? 0 : targetClipDuration;

    const existingTrack = project.timeline.tracks.find((t) => t.kind === targetTrackKind);
    const trackId = existingTrack?.id ?? toTrackId(`track_${targetTrackKind}_export`);

    const baselineClip: ProjectDocument['timeline']['tracks'][number]['clips'][number] = {
      id: toClipId('clip_export_baseline'),
      trackId,
      assetId: asset.id,
      kind: asset.kind,
      name: asset.name,
      timelineStartMs: 0,
      durationMs: targetClipDuration,
      sourceInMs: 0,
      sourceOutMs,
      speed: 1,
      volume: 1,
      muted: false,
    };

    const nextTracks: ProjectDocument['timeline']['tracks'] = existingTrack
      ? project.timeline.tracks.map((track) =>
          track.id === existingTrack.id ? { ...track, visible: true, clips: [baselineClip] } : { ...track, clips: [] },
        )
      : [
          ...project.timeline.tracks.map((track) => ({ ...track, clips: [] })),
          {
            id: trackId,
            kind: targetTrackKind,
            name: isAudio ? 'Audio Export' : 'Video Export',
            order: project.timeline.tracks.length,
            visible: true,
            locked: false,
            muted: false,
            volume: 1,
            clips: [baselineClip],
          },
        ];

    return {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: nextTracks,
      },
    };
  }

  async function pickExportDestination(
    assetId: AssetId,
    format: ExportContainerFormat,
    mode: 'video' | 'audio',
  ): Promise<Result<string | null>> {
    const project = activeProject.value;
    const asset = project?.assets.find((item) => item.id === assetId);
    if (!asset) {
      return err(
        createAppError('NOT_FOUND', 'Selected media asset could not be found in project.', {
          userMessage: 'Please select an imported media clip first.',
          recoverable: true,
        }),
      );
    }

    return getServices().fileSystem.pickExportSavePath({
      defaultFileName: suggestExportDefaultName(asset, mode),
      format,
    });
  }

  async function exportMediaAsset(params: {
    readonly assetId: AssetId;
    readonly outputPath: string;
    readonly settings: ExportSettings;
    readonly subtitleCues?: readonly SubtitleCue[];
    readonly subtitleDisplayMode?: SubtitleDisplayMode;
  }): Promise<Result<ExportVerificationResult>> {
    if (activeExportJobId.value) {
      return err(
        createAppError('VALIDATION_ERROR', 'Another export job is already running.', {
          userMessage: 'Wait for the active export to finish or cancel it first.',
          recoverable: true,
        }),
      );
    }

    const project = activeProject.value;
    const targetAsset = project?.assets.find((item) => item.id === params.assetId);
    if (!project || !targetAsset) {
      const missingErr = createAppError('NOT_FOUND', 'Export source asset not found in active project.', {
        userMessage: 'Could not find the selected clip in the current project.',
        recoverable: true,
      });
      exportError.value = missingErr;
      return err(missingErr);
    }

    const audioMode = isAudioExportFormat(params.settings.format);
    if (audioMode && !targetAsset.audio) {
      const noAudioErr = createAppError(
        'UNSUPPORTED_FORMAT',
        `Asset "${targetAsset.name}" has no audio stream.`,
        {
          userMessage: 'Selected clip has no audio stream to convert or extract.',
          recoverable: true,
        },
      );
      exportError.value = noAudioErr;
      return err(noAudioErr);
    }

    if (!audioMode && targetAsset.kind === 'audio') {
      const noVideoErr = createAppError(
        'UNSUPPORTED_FORMAT',
        `Cannot export audio-only asset "${targetAsset.name}" as video.`,
        {
          userMessage: 'Audio-only files can only be converted to MP3, WAV, AAC, FLAC, or M4A.',
          recoverable: true,
        },
      );
      exportError.value = noVideoErr;
      return err(noVideoErr);
    }

    const jobId = createUniqueJobId('export');
    const snapshot = buildBaselineExportSnapshot(project, targetAsset);

    activeExportJobId.value = jobId;
    exportError.value = null;
    exportProgress.value = null;
    lastExportResult.value = null;
    statusMessage.value = audioMode
      ? `Converting "${targetAsset.name}" to ${params.settings.format.toUpperCase()}...`
      : `Exporting "${targetAsset.name}" to ${params.settings.format.toUpperCase()}...`;

    try {
      const res = await getServices().renderService.startExport(
        {
          jobId,
          project: snapshot,
          outputPath: params.outputPath,
          settings: params.settings,
          ...(params.subtitleCues && params.subtitleCues.length > 0 && !audioMode
            ? {
                subtitleCues: [...params.subtitleCues],
                subtitleDisplayMode: params.subtitleDisplayMode ?? 'source',
              }
            : {}),
        },
        (progress) => {
          exportProgress.value = progress;
        },
      );

      if (!res.ok) {
        if (res.error.code === 'JOB_CANCELLED') {
          statusMessage.value = `Cancelled export of "${targetAsset.name}"`;
        } else {
          exportError.value = res.error;
          errorBanner.value = res.error;
          statusMessage.value = `Export failed for "${targetAsset.name}"`;
        }
        return res;
      }

      lastExportResult.value = res.value;
      statusMessage.value = audioMode
        ? `Audio saved & verified: ${res.value.outputPath}`
        : `Export verified: ${res.value.outputPath}`;
      return res;
    } finally {
      activeExportJobId.value = null;
    }
  }

  async function cancelActiveExport(): Promise<void> {
    const jobId = activeExportJobId.value;
    if (!jobId) return;
    await getServices().renderService.cancelExport(jobId);
  }

  function getAssetSubtitles(assetId: AssetId): AssetSubtitleSet | null {
    return activeProject.value?.subtitlesByAsset?.[assetId] ?? null;
  }

  function resolveAudioCapableAsset(assetId?: AssetId): MediaAsset | null {
    const project = activeProject.value;
    const readyAudioAssets =
      project?.assets.filter((item) => item.status !== 'missing' && Boolean(item.audio)) ?? [];
    const requested = assetId
      ? readyAudioAssets.find((item) => item.id === assetId)
      : undefined;
    const selected = selectedAssetId.value
      ? readyAudioAssets.find((item) => item.id === selectedAssetId.value)
      : undefined;
    return requested ?? selected ?? readyAudioAssets[0] ?? null;
  }

  function openSubtitleDialog(assetId?: AssetId): void {
    subtitleTargetAssetId.value = resolveAudioCapableAsset(assetId)?.id ?? null;
    if (!isGeneratingSubtitles.value) {
      subtitleError.value = null;
      subtitleProgress.value = null;
      lastSubtitleWarnings.value = [];
    }
    isSubtitleDialogOpen.value = true;
  }

  function closeSubtitleDialog(): void {
    isSubtitleDialogOpen.value = false;
  }

  function openAudioStudio(assetId?: AssetId): void {
    audioStudioAssetId.value = resolveAudioCapableAsset(assetId)?.id ?? null;
    if (!isCleaningAudio.value) {
      audioDenoiseError.value = null;
      audioDenoiseProgress.value = null;
      audioDenoiseExportResult.value = null;
    }
    if (aiCapabilities.value === null) {
      void refreshAiCapabilities();
    }
    isAudioStudioOpen.value = true;
  }

  function closeAudioStudio(): void {
    isAudioStudioOpen.value = false;
  }

  function getCleanedPreview(assetId: AssetId): AudioDenoisePreviewResult | null {
    return cleanedAudioPreviewByAsset.value[assetId] ?? null;
  }

  function clearCleanedPreview(assetId: AssetId): void {
    const nextMap = { ...cleanedAudioPreviewByAsset.value };
    delete nextMap[assetId];
    cleanedAudioPreviewByAsset.value = nextMap;
  }

  async function generateCleanedAudioPreview(params: {
    readonly assetId: AssetId;
    readonly options: AudioDenoiseOptions;
  }): Promise<Result<AudioDenoisePreviewResult>> {
    if (activeAudioDenoiseJobId.value) {
      return err(
        createAppError('VALIDATION_ERROR', 'An audio noise reduction job is already running.', {
          userMessage: 'Wait for the current noise reduction job to finish or cancel it first.',
          recoverable: true,
        }),
      );
    }

    const mediaProcessor = getServices().mediaProcessor;
    if (!mediaProcessor.denoiseAudioPreview) {
      const unsupportedErr = createAppError(
        'UNSUPPORTED_FORMAT',
        'Audio noise reduction is not implemented on this platform.',
        {
          userMessage: 'Noise reduction preview is unavailable in this environment.',
          recoverable: false,
        },
      );
      audioDenoiseError.value = unsupportedErr;
      return err(unsupportedErr);
    }

    const targetAsset = activeProject.value?.assets.find((item) => item.id === params.assetId);
    if (!targetAsset || !targetAsset.audio) {
      const notFoundErr = createAppError(
        'UNSUPPORTED_FORMAT',
        'Selected asset does not exist or has no audio stream.',
        {
          userMessage: 'Choose an imported video or audio clip with an audio track.',
          recoverable: true,
        },
      );
      audioDenoiseError.value = notFoundErr;
      return err(notFoundErr);
    }

    if (!cacheDirs.value) {
      const cacheErr = createAppError(
        'STORAGE_ERROR',
        'Audio clean cache folder is not initialized.',
        {
          userMessage: 'Local preview cache directory is not ready yet.',
          recoverable: true,
        },
      );
      audioDenoiseError.value = cacheErr;
      return err(cacheErr);
    }

    const cleanDir =
      cacheDirs.value.audioCleanDir ?? joinCacheFilePath(cacheDirs.value.rootDir, 'audio-clean');
    const outputPath = joinCacheFilePath(cleanDir, `${targetAsset.id}.clean.wav`);
    const jobId = createUniqueJobId('denoise_prev');

    activeAudioDenoiseJobId.value = jobId;
    audioDenoiseError.value = null;
    audioDenoiseProgress.value = null;
    statusMessage.value = `Cleaning background noise for "${targetAsset.name}" (${params.options.engine})...`;

    try {
      const res = await mediaProcessor.denoiseAudioPreview(
        {
          jobId,
          sourcePath: targetAsset.originalPath,
          outputPath,
          options: params.options,
        },
        (progress) => {
          audioDenoiseProgress.value = progress;
        },
      );

      if (!res.ok) {
        if (res.error.code === 'JOB_CANCELLED') {
          statusMessage.value = `Cancelled noise reduction for "${targetAsset.name}"`;
        } else {
          audioDenoiseError.value = res.error;
          errorBanner.value = res.error;
          statusMessage.value = `Noise reduction failed for "${targetAsset.name}"`;
        }
        return res;
      }

      cleanedAudioPreviewByAsset.value = {
        ...cleanedAudioPreviewByAsset.value,
        [targetAsset.id]: res.value,
      };
      const prevVersion = cleanedPreviewVersionByAsset.value[targetAsset.id] ?? 0;
      cleanedPreviewVersionByAsset.value = {
        ...cleanedPreviewVersionByAsset.value,
        [targetAsset.id]: prevVersion + 1,
      };
      statusMessage.value = `Clean A/B audio preview ready for "${targetAsset.name}"`;
      return res;
    } finally {
      activeAudioDenoiseJobId.value = null;
    }
  }

  async function pickDenoisedDestination(params: {
    readonly assetId: AssetId;
    readonly extension: string;
    readonly filterLabel: string;
  }): Promise<Result<string | null>> {
    const asset = activeProject.value?.assets.find((item) => item.id === params.assetId);
    if (!asset) {
      return err(
        createAppError('NOT_FOUND', 'Target media asset was not found.', {
          userMessage: 'Please select an imported video or audio file.',
          recoverable: true,
        }),
      );
    }

    const dotIndex = asset.name.lastIndexOf('.');
    const baseStem = dotIndex > 0 ? asset.name.slice(0, dotIndex) : asset.name;
    const picker = getServices().fileSystem.pickDenoisedSavePath;
    if (!picker) {
      return err(
        createAppError('UNSUPPORTED_FORMAT', 'Clean save picker is unavailable on this platform.', {
          userMessage: 'Cannot open file save dialog in this environment.',
          recoverable: false,
        }),
      );
    }

    const picked = await picker({
      defaultFileName: `${baseStem}_clean`,
      extension: params.extension,
      filterLabel: params.filterLabel,
    });
    if (!picked.ok) {
      errorBanner.value = picked.error;
    }
    return picked;
  }

  async function exportCleanMediaCopy(params: {
    readonly assetId: AssetId;
    readonly outputPath: string;
    readonly options: AudioDenoiseOptions;
  }): Promise<Result<ExportVerificationResult>> {
    if (activeAudioDenoiseJobId.value) {
      return err(
        createAppError('VALIDATION_ERROR', 'An audio noise reduction job is already running.', {
          userMessage: 'Wait for the active audio cleaning task to finish or cancel it first.',
          recoverable: true,
        }),
      );
    }

    const mediaProcessor = getServices().mediaProcessor;
    if (!mediaProcessor.exportDenoisedMedia) {
      const unsupportedErr = createAppError(
        'UNSUPPORTED_FORMAT',
        'Clean audio export is not implemented on this platform.',
        {
          userMessage: 'Clean media export is unavailable in this environment.',
          recoverable: false,
        },
      );
      audioDenoiseError.value = unsupportedErr;
      return err(unsupportedErr);
    }

    const targetAsset = activeProject.value?.assets.find((item) => item.id === params.assetId);
    if (!targetAsset || !targetAsset.audio) {
      const noAudioErr = createAppError(
        'UNSUPPORTED_FORMAT',
        'Target asset has no audio track to denoise.',
        {
          userMessage: 'Select a video or audio clip containing an audio track.',
          recoverable: true,
        },
      );
      audioDenoiseError.value = noAudioErr;
      return err(noAudioErr);
    }

    if (pathsEqualNormalized(targetAsset.originalPath, params.outputPath)) {
      const overwriteErr = createAppError(
        'PATH_SECURITY_ERROR',
        'Clean export path cannot overwrite original media.',
        {
          userMessage:
            'Please save to a new file path. VideoForge AI never overwrites original media files.',
          recoverable: true,
        },
      );
      audioDenoiseError.value = overwriteErr;
      return err(overwriteErr);
    }

    const jobId = createUniqueJobId('denoise_exp');
    activeAudioDenoiseJobId.value = jobId;
    audioDenoiseError.value = null;
    audioDenoiseExportResult.value = null;
    audioDenoiseProgress.value = null;
    statusMessage.value = `Exporting noise-reduced copy of "${targetAsset.name}"...`;

    try {
      const res = await mediaProcessor.exportDenoisedMedia(
        {
          jobId,
          sourcePath: targetAsset.originalPath,
          outputPath: params.outputPath,
          options: params.options,
        },
        (progress) => {
          audioDenoiseProgress.value = progress;
        },
      );

      if (!res.ok) {
        if (res.error.code === 'JOB_CANCELLED') {
          statusMessage.value = `Cancelled clean export for "${targetAsset.name}"`;
        } else {
          audioDenoiseError.value = res.error;
          errorBanner.value = res.error;
          statusMessage.value = `Clean export failed for "${targetAsset.name}"`;
        }
        return res;
      }

      audioDenoiseExportResult.value = res.value;
      statusMessage.value = `Saved clean media copy: ${res.value.outputPath}`;
      return res;
    } finally {
      activeAudioDenoiseJobId.value = null;
    }
  }

  async function cancelActiveAudioDenoiseJob(): Promise<void> {
    const jobId = activeAudioDenoiseJobId.value;
    if (!jobId) return;
    await getServices().mediaProcessor.cancelTask(jobId);
  }

  function setPreviewSubtitleMode(mode: 'off' | SubtitleDisplayMode): void {
    previewSubtitleMode.value = mode;
  }

  async function refreshAiCapabilities(): Promise<void> {
    const aiService = getServices().aiService;
    if (!aiService) {
      aiCapabilities.value = null;
      return;
    }
    const res = await aiService.checkCapabilities();
    if (res.ok) {
      aiCapabilities.value = res.value;
    }
  }

  async function generateSubtitlesForAsset(params: {
    readonly assetId: AssetId;
    readonly sourceLanguage: SubtitleLanguage;
    readonly targetLanguage: SubtitleTargetLanguage;
    readonly whisperModel: WhisperModelSize;
    readonly translationProvider: SubtitleTranslationProvider;
    readonly geminiApiKey?: string;
  }): Promise<Result<AssetSubtitleSet>> {
    if (activeSubtitleJobId.value) {
      return err(
        createAppError('VALIDATION_ERROR', 'A subtitle job is already running.', {
          userMessage: 'Wait for the active speech-to-text job to finish or cancel it first.',
          recoverable: true,
        }),
      );
    }

    const aiService = getServices().aiService;
    if (!aiService) {
      const missingErr = createAppError(
        'AI_EXECUTION_FAILED',
        'AI processing service is not configured on this platform.',
        {
          userMessage: 'AI speech-to-text service is unavailable.',
          recoverable: true,
        },
      );
      subtitleError.value = missingErr;
      return err(missingErr);
    }

    const project = activeProject.value;
    const targetAsset = project?.assets.find((item) => item.id === params.assetId);
    if (!project || !targetAsset) {
      const notFound = createAppError('NOT_FOUND', 'Target asset was not found in active project.', {
        userMessage: 'Please select an imported video or audio clip first.',
        recoverable: true,
      });
      subtitleError.value = notFound;
      return err(notFound);
    }

    if (!targetAsset.audio) {
      const noAudio = createAppError(
        'UNSUPPORTED_FORMAT',
        `Asset "${targetAsset.name}" does not have an audio stream.`,
        {
          userMessage: 'Only video or audio clips with speech/audio tracks can generate text subtitles.',
          recoverable: true,
        },
      );
      subtitleError.value = noAudio;
      return err(noAudio);
    }

    const jobId = createUniqueJobId('sub');
    activeSubtitleJobId.value = jobId;
    subtitleError.value = null;
    subtitleProgress.value = null;
    lastSubtitleWarnings.value = [];
    statusMessage.value = `Generating subtitles for "${targetAsset.name}"...`;

    try {
      const trimmedKey = params.geminiApiKey?.trim();
      const res = await aiService.generateSubtitles(
        {
          jobId,
          sourcePath: targetAsset.originalPath,
          sourceLanguage: params.sourceLanguage,
          targetLanguage: params.targetLanguage,
          whisperModel: params.whisperModel,
          translationProvider: params.translationProvider,
          ...(trimmedKey ? { geminiApiKey: trimmedKey } : {}),
        },
        (progress) => {
          subtitleProgress.value = progress;
        },
      );

      if (!res.ok) {
        if (res.error.code === 'JOB_CANCELLED') {
          statusMessage.value = `Cancelled subtitle extraction for "${targetAsset.name}"`;
        } else {
          subtitleError.value = res.error;
          errorBanner.value = res.error;
          statusMessage.value = `Subtitle extraction failed for "${targetAsset.name}"`;
        }
        return res;
      }

      const subtitleSet: AssetSubtitleSet = {
        assetId: targetAsset.id,
        detectedLanguage: res.value.detectedLanguage,
        sourceLanguage: res.value.sourceLanguage,
        targetLanguage: res.value.targetLanguage,
        modelUsed: res.value.modelUsed,
        translationProvider: res.value.translationProvider,
        generatedAtIso: new Date().toISOString(),
        cues: res.value.cues,
      };

      const currentProject = activeProject.value;
      if (currentProject) {
        activeProject.value = {
          ...currentProject,
          subtitlesByAsset: {
            ...(currentProject.subtitlesByAsset ?? {}),
            [targetAsset.id]: subtitleSet,
          },
        };
      }

      if (selectedAssetId.value !== targetAsset.id) {
        selectedAssetId.value = targetAsset.id;
      }
      if (previewSubtitleMode.value === 'off') {
        previewSubtitleMode.value = res.value.translatedFullText ? 'bilingual' : 'source';
      }

      lastSubtitleWarnings.value = res.value.warnings;
      hasUnsavedChanges.value = true;
      statusMessage.value = `Generated ${subtitleSet.cues.length} subtitle cue(s) for "${targetAsset.name}"`;
      await persistAutosave();
      return { ok: true, value: subtitleSet };
    } finally {
      activeSubtitleJobId.value = null;
    }
  }

  async function cancelActiveSubtitleJob(): Promise<void> {
    const jobId = activeSubtitleJobId.value;
    if (!jobId) return;
    await getServices().aiService?.cancelTask(jobId);
  }

  async function updateSubtitleCueText(params: {
    readonly assetId: AssetId;
    readonly cueId: string;
    readonly field: 'text' | 'translatedText';
    readonly value: string;
  }): Promise<void> {
    const project = activeProject.value;
    const existingSet = project?.subtitlesByAsset?.[params.assetId];
    if (!project || !existingSet) return;

    const updatedCues = existingSet.cues.map((cue) => {
      if (cue.id !== params.cueId) return cue;
      if (params.field === 'text') {
        return { ...cue, text: params.value };
      }
      const nextTranslated = params.value.trim();
      return {
        id: cue.id,
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cue.text,
        ...(nextTranslated ? { translatedText: params.value } : {}),
      };
    });

    activeProject.value = {
      ...project,
      subtitlesByAsset: {
        ...(project.subtitlesByAsset ?? {}),
        [params.assetId]: {
          ...existingSet,
          cues: updatedCues,
        },
      },
    };
    hasUnsavedChanges.value = true;
    await persistAutosave();
  }

  async function exportSubtitleDocument(params: {
    readonly assetId: AssetId;
    readonly format: 'srt' | 'txt';
    readonly displayMode: SubtitleDisplayMode;
  }): Promise<Result<string | null>> {
    const project = activeProject.value;
    const asset = project?.assets.find((item) => item.id === params.assetId);
    const subtitleSet = project?.subtitlesByAsset?.[params.assetId];
    if (!project || !asset || !subtitleSet || subtitleSet.cues.length === 0) {
      return err(
        createAppError('NOT_FOUND', 'No generated subtitles found for the selected asset.', {
          userMessage: 'Generate subtitles first before saving an .srt or .txt file.',
          recoverable: true,
        }),
      );
    }

    const fileSystem = getServices().fileSystem;
    if (!fileSystem.pickTextSavePath || !fileSystem.writeTextFile) {
      return err(
        createAppError('UNSUPPORTED_FORMAT', 'Subtitle file saving is not supported on this platform.', {
          userMessage: 'Local file saving is unavailable in this environment.',
          recoverable: false,
        }),
      );
    }

    const dotIndex = asset.name.lastIndexOf('.');
    const baseStem = dotIndex > 0 ? asset.name.slice(0, dotIndex) : asset.name;
    const picked = await fileSystem.pickTextSavePath({
      defaultFileName: `${baseStem}_${params.displayMode}_subtitles`,
      extension: params.format,
      filterLabel: params.format === 'srt' ? 'SubRip Subtitles (SRT)' : 'Plain Text Transcript (TXT)',
    });
    if (!picked.ok) {
      errorBanner.value = picked.error;
      return picked;
    }
    if (!picked.value) {
      return { ok: true, value: null };
    }

    const content =
      params.format === 'srt'
        ? buildSrtDocument(subtitleSet.cues, params.displayMode)
        : buildPlainTextDocument(subtitleSet.cues, params.displayMode);

    const written = await fileSystem.writeTextFile(picked.value, content);
    if (!written.ok) {
      errorBanner.value = written.error;
      return written;
    }

    statusMessage.value = `Saved ${params.format.toUpperCase()} subtitles: ${written.value}`;
    return written;
  }

  function resolveAssetUrl(localPath: string): string {
    return getServices().fileSystem.toPreviewUrl(localPath);
  }

  async function refreshProjectList(): Promise<void> {
    const listed = await getServices().projectStorage.listProjects();
    if (!listed.ok) {
      errorBanner.value = listed.error;
      return;
    }
    projects.value = listed.value;
  }

  async function initialize(
    customServices?: PlatformServices,
    customCacheDirsResolver?: CacheDirsResolver,
  ): Promise<void> {
    if (customServices) {
      services = customServices;
    }
    if (customCacheDirsResolver) {
      resolveCacheDirs = customCacheDirsResolver;
    }

    isInitializing.value = true;
    errorBanner.value = null;
    statusMessage.value = 'Checking FFmpeg, fonts, and local project storage...';

    try {
      const currentServices = getServices();
      const [capsRes, cacheRes, aiCapsRes] = await Promise.all([
        currentServices.mediaProcessor.checkCapabilities(),
        resolveCacheDirs(),
        currentServices.aiService
          ? currentServices.aiService.checkCapabilities()
          : Promise.resolve(null),
      ]);

      if (aiCapsRes && aiCapsRes.ok) {
        aiCapabilities.value = aiCapsRes.value;
      }

      if (capsRes.ok) {
        capabilities.value = capsRes.value;
      } else {
        errorBanner.value = capsRes.error;
      }

      if (cacheRes.ok) {
        cacheDirs.value = cacheRes.value;
      } else if (!errorBanner.value) {
        errorBanner.value = cacheRes.error;
      }

      await refreshProjectList();

      if (projects.value.length > 0 && projects.value[0]) {
        await openProject(projects.value[0].id);
      } else {
        await createNewProject('Untitled Project');
      }

      statusMessage.value = 'Workspace ready';
    } finally {
      isInitializing.value = false;
    }
  }

  async function checkAndSetRecoveryCandidate(projectId: ProjectId): Promise<void> {
    const recRes = await getServices().projectStorage.loadRecovery(projectId);
    if (recRes.ok && recRes.value) {
      recoveryCandidate.value = recRes.value;
    } else {
      recoveryCandidate.value = null;
    }
  }

  async function createNewProject(name: string): Promise<boolean> {
    const created = await getServices().projectStorage.createProject(name);
    if (!created.ok) {
      errorBanner.value = created.error;
      return false;
    }

    activeProject.value = created.value;
    recoveryCandidate.value = null;
    selectedAssetId.value = created.value.assets[0]?.id ?? null;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = created.value.updatedAtIso;
    statusMessage.value = `Created project "${created.value.name}"`;
    isProjectHubOpen.value = false;
    await refreshProjectList();
    return true;
  }

  async function openProject(projectId: ProjectId): Promise<boolean> {
    const loaded = await getServices().projectStorage.loadProject(projectId);
    if (!loaded.ok) {
      errorBanner.value = loaded.error;
      return false;
    }

    activeProject.value = loaded.value;
    selectedAssetId.value = loaded.value.assets[0]?.id ?? null;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = loaded.value.updatedAtIso;
    statusMessage.value = `Opened "${loaded.value.name}"`;
    isProjectHubOpen.value = false;
    await checkAndSetRecoveryCandidate(projectId);
    return true;
  }

  async function restoreRecovery(): Promise<void> {
    const candidate = recoveryCandidate.value;
    if (!candidate) return;
    activeProject.value = candidate;
    selectedAssetId.value = candidate.assets[0]?.id ?? null;
    recoveryCandidate.value = null;
    hasUnsavedChanges.value = true;
    statusMessage.value = 'Recovered autosave snapshot — remember to Save Project.';
  }

  async function dismissRecovery(): Promise<void> {
    const project = activeProject.value;
    if (project) {
      await getServices().projectStorage.clearRecovery(project.id);
    }
    recoveryCandidate.value = null;
    await refreshProjectList();
  }

  async function saveCurrentProject(): Promise<boolean> {
    const project = activeProject.value;
    if (!project) return false;

    isSaving.value = true;
    try {
      const updatedAtIso = new Date().toISOString();
      const snapshot: ProjectDocument = { ...project, updatedAtIso };
      const saved = await getServices().projectStorage.saveProject(snapshot);
      if (!saved.ok) {
        errorBanner.value = saved.error;
        return false;
      }

      activeProject.value = snapshot;
      hasUnsavedChanges.value = false;
      lastSavedAtIso.value = updatedAtIso;
      recoveryCandidate.value = null;
      statusMessage.value = `Saved "${snapshot.name}"`;
      await refreshProjectList();
      return true;
    } finally {
      isSaving.value = false;
    }
  }

  async function persistAutosave(): Promise<void> {
    const project = activeProject.value;
    if (!project) return;
    const updatedAtIso = new Date().toISOString();
    const snapshot: ProjectDocument = { ...project, updatedAtIso };
    activeProject.value = snapshot;
    const saved = await getServices().projectStorage.saveAutosave(snapshot);
    if (saved.ok) {
      await refreshProjectList();
    }
  }

  async function renameCurrentProject(newName: string): Promise<boolean> {
    const project = activeProject.value;
    if (!project) return false;

    const updated: ProjectDocument = {
      ...project,
      name: newName.trim(),
      updatedAtIso: new Date().toISOString(),
    };
    const saved = await getServices().projectStorage.saveProject(updated);
    if (!saved.ok) {
      errorBanner.value = saved.error;
      return false;
    }

    activeProject.value = updated;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = updated.updatedAtIso;
    statusMessage.value = `Renamed project to "${updated.name}"`;
    await refreshProjectList();
    return true;
  }

  async function duplicateProjectById(projectId: ProjectId, copyName: string): Promise<boolean> {
    const duplicated = await getServices().projectStorage.duplicateProject(projectId, copyName);
    if (!duplicated.ok) {
      errorBanner.value = duplicated.error;
      return false;
    }
    await refreshProjectList();
    statusMessage.value = `Duplicated project as "${duplicated.value.name}"`;
    return true;
  }

  async function deleteProjectById(projectId: ProjectId): Promise<boolean> {
    const deleted = await getServices().projectStorage.deleteProject(projectId);
    if (!deleted.ok) {
      errorBanner.value = deleted.error;
      return false;
    }

    await refreshProjectList();
    if (activeProject.value?.id === projectId) {
      recoveryCandidate.value = null;
      if (projects.value.length > 0 && projects.value[0]) {
        await openProject(projects.value[0].id);
      } else {
        await createNewProject('Untitled Project');
      }
    }
    statusMessage.value = 'Deleted project';
    return true;
  }

  async function importMediaFiles(): Promise<void> {
    if (isImporting.value) return;
    if (!activeProject.value) {
      const created = await createNewProject('Untitled Project');
      if (!created) return;
    }

    isImporting.value = true;
    errorBanner.value = null;

    try {
      const picked = await getServices().fileSystem.pickMediaFiles({ multiple: true });
      if (!picked.ok) {
        errorBanner.value = picked.error;
        return;
      }
      if (picked.value.length === 0) {
        return;
      }

      const project = activeProject.value;
      if (!project) return;

      const addedAssets: MediaAsset[] = [];
      for (const filePath of picked.value) {
        const duplicate = project.assets.some((existing) =>
          pathsEqualNormalized(existing.originalPath, filePath),
        );
        if (duplicate) {
          continue;
        }

        statusMessage.value = `Probing ${filePath}...`;
        const probed = await getServices().mediaProcessor.probeMedia(filePath);
        if (!probed.ok) {
          errorBanner.value = probed.error;
          continue;
        }

        const assetId = createAssetId();
        let thumbnailPath: string | undefined;
        if (probed.value.video && cacheDirs.value) {
          const thumbSeekMs =
            probed.value.durationMs > 200
              ? Math.min(1000, Math.floor(probed.value.durationMs / 4))
              : 0;
          const tentativeOut = joinCacheFilePath(cacheDirs.value.thumbnailsDir, `${assetId}.jpg`);
          const thumbRes = await getServices().mediaProcessor.generateThumbnail({
            sourcePath: filePath,
            outputPath: tentativeOut,
            timestampMs: thumbSeekMs,
            maxWidth: 320,
          });
          if (thumbRes.ok) {
            thumbnailPath = thumbRes.value.outputPath;
          }
        }

        const built = buildMediaAssetFromProbe({
          id: assetId,
          path: filePath,
          probe: probed.value,
          ...(thumbnailPath !== undefined ? { thumbnailPath } : {}),
        });
        if (!built.ok) {
          errorBanner.value = built.error;
          continue;
        }

        addedAssets.push(built.value);
      }

      if (addedAssets.length > 0 && activeProject.value) {
        activeProject.value = {
          ...activeProject.value,
          assets: [...activeProject.value.assets, ...addedAssets],
        };
        selectedAssetId.value = addedAssets[0]?.id ?? selectedAssetId.value;
        hasUnsavedChanges.value = true;
        statusMessage.value = `Imported ${addedAssets.length} media file(s)`;
        await persistAutosave();
      } else {
        statusMessage.value = 'No new media files imported';
      }
    } finally {
      isImporting.value = false;
    }
  }

  async function generateProxyForAsset(assetId: AssetId): Promise<void> {
    const project = activeProject.value;
    if (!project) return;

    const targetAsset = project.assets.find((item) => item.id === assetId);
    if (!targetAsset || targetAsset.kind !== 'video') return;
    if (activeJobIdByAsset.value[assetId]) return;

    if (!cacheDirs.value) {
      errorBanner.value = createAppError(
        'STORAGE_ERROR',
        'Media cache directories are not initialized.',
        {
          userMessage: 'Cannot generate proxy because local cache folder could not be resolved.',
          recoverable: true,
        },
      );
      return;
    }

    const jobId = createUniqueJobId('proxy');
    const outputPath = joinCacheFilePath(cacheDirs.value.proxiesDir, `${assetId}.proxy.mp4`);

    updateAsset(assetId, (asset) => ({ ...asset, status: 'proxying' }));
    activeJobIdByAsset.value = { ...activeJobIdByAsset.value, [assetId]: jobId };
    statusMessage.value = `Generating preview proxy for "${targetAsset.name}"...`;

    try {
      const res = await getServices().mediaProcessor.generateProxy(
        {
          jobId,
          sourcePath: targetAsset.originalPath,
          outputPath,
          maxHeight: 720,
        },
        (progress) => {
          proxyJobs.value = { ...proxyJobs.value, [assetId]: progress };
        },
      );

      if (!res.ok) {
        updateAsset(assetId, (asset) => ({ ...asset, status: 'ready' }));
        if (res.error.code !== 'JOB_CANCELLED') {
          errorBanner.value = res.error;
          statusMessage.value = `Proxy failed for "${targetAsset.name}"`;
        } else {
          statusMessage.value = `Cancelled proxy for "${targetAsset.name}"`;
        }
        return;
      }

      updateAsset(assetId, (asset) => ({
        ...asset,
        status: 'ready',
        proxy: {
          path: res.value.outputPath,
          width: res.value.width,
          height: res.value.height,
          codec: res.value.codec,
          generatedAtIso: new Date().toISOString(),
        },
      }));
      hasUnsavedChanges.value = true;
      statusMessage.value = `Preview proxy ready for "${targetAsset.name}"`;
      await persistAutosave();
    } finally {
      const nextJobs = { ...proxyJobs.value };
      delete nextJobs[assetId];
      proxyJobs.value = nextJobs;

      const nextActiveIds = { ...activeJobIdByAsset.value };
      delete nextActiveIds[assetId];
      activeJobIdByAsset.value = nextActiveIds;
    }
  }

  async function cancelProxyForAsset(assetId: AssetId): Promise<void> {
    const jobId = activeJobIdByAsset.value[assetId];
    if (!jobId) return;
    await getServices().mediaProcessor.cancelTask(jobId);
  }

  async function removeAsset(assetId: AssetId): Promise<void> {
    const project = activeProject.value;
    if (!project) return;

    const remainingAssets = project.assets.filter((item) => item.id !== assetId);
    const cleanedTracks = project.timeline.tracks.map((track) => ({
      ...track,
      clips: track.clips.filter((clip) => clip.assetId !== assetId),
    }));

    const nextSubtitlesByAsset = project.subtitlesByAsset
      ? { ...project.subtitlesByAsset }
      : undefined;
    if (nextSubtitlesByAsset) {
      delete nextSubtitlesByAsset[assetId];
    }

    clearCleanedPreview(assetId);
    const nextVersions = { ...cleanedPreviewVersionByAsset.value };
    delete nextVersions[assetId];
    cleanedPreviewVersionByAsset.value = nextVersions;

    activeProject.value = {
      ...project,
      assets: remainingAssets,
      timeline: {
        ...project.timeline,
        tracks: cleanedTracks,
      },
      ...(nextSubtitlesByAsset ? { subtitlesByAsset: nextSubtitlesByAsset } : {}),
    };

    if (selectedAssetId.value === assetId) {
      selectedAssetId.value = remainingAssets[0]?.id ?? null;
    }

    hasUnsavedChanges.value = true;
    statusMessage.value = 'Removed asset from project library';
    await persistAutosave();
  }

  function updateAsset(assetId: AssetId, updater: (asset: MediaAsset) => MediaAsset): void {
    const project = activeProject.value;
    if (!project) return;
    activeProject.value = {
      ...project,
      assets: project.assets.map((asset) => (asset.id === assetId ? updater(asset) : asset)),
    };
  }

  return {
    capabilities,
    aiCapabilities,
    cacheDirs,
    projects,
    activeProject,
    recoveryCandidate,
    selectedAssetId,
    selectedAsset,
    selectedPreview,
    activeAssetSubtitles,
    proxyJobs,
    activeJobIdByAsset,
    activeProxyJobCount,
    isFfmpegReady,
    isKhmerTypographyReady,
    isAiSubtitleReady,
    isInitializing,
    isImporting,
    isSaving,
    hasUnsavedChanges,
    lastSavedAtIso,
    statusMessage,
    errorBanner,
    isProjectHubOpen,
    isKhmerLabOpen,
    isExportDialogOpen,
    exportDialogMode,
    exportTargetAssetId,
    exportPreferBurnSubtitles,
    exportProgress,
    activeExportJobId,
    lastExportResult,
    exportError,
    isExporting,
    isSubtitleDialogOpen,
    subtitleTargetAssetId,
    subtitleProgress,
    activeSubtitleJobId,
    subtitleError,
    lastSubtitleWarnings,
    previewSubtitleMode,
    isGeneratingSubtitles,
    isAudioStudioOpen,
    audioStudioAssetId,
    audioDenoiseProgress,
    activeAudioDenoiseJobId,
    audioDenoiseError,
    audioDenoiseExportResult,
    cleanedAudioPreviewByAsset,
    cleanedPreviewVersionByAsset,
    isCleaningAudio,
    isRnnoiseReady,
    isDeepFilterNetReady,
    clearError,
    selectAsset,
    openProjectHub,
    openKhmerLab,
    openExportDialog,
    closeExportDialog,
    openSubtitleDialog,
    closeSubtitleDialog,
    openAudioStudio,
    closeAudioStudio,
    getCleanedPreview,
    clearCleanedPreview,
    generateCleanedAudioPreview,
    pickDenoisedDestination,
    exportCleanMediaCopy,
    cancelActiveAudioDenoiseJob,
    setPreviewSubtitleMode,
    getAssetSubtitles,
    refreshAiCapabilities,
    generateSubtitlesForAsset,
    cancelActiveSubtitleJob,
    updateSubtitleCueText,
    exportSubtitleDocument,
    pickExportDestination,
    exportMediaAsset,
    cancelActiveExport,
    resolveAssetUrl,
    initialize,
    refreshProjectList,
    createNewProject,
    openProject,
    restoreRecovery,
    dismissRecovery,
    saveCurrentProject,
    renameCurrentProject,
    duplicateProjectById,
    deleteProjectById,
    importMediaFiles,
    generateProxyForAsset,
    cancelProxyForAsset,
    removeAsset,
  };
});
