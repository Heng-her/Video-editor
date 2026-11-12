import type {
  FFmpegCapabilities,
  JobProgressEvent,
  MediaProbeResult,
  PlatformServices,
  ProjectSummary,
} from '@videoforge/media-engine';
import { createDefaultExportSettings, createEmptyProject, type ProjectDocument } from '@videoforge/project-schema';
import { err, ok, createAppError, toAssetId, toProjectId } from '@videoforge/shared';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorWorkspaceStore } from './editor-workspace.js';

function createMockPlatformSetup() {
  const savedDocs = new Map<string, ProjectDocument>();
  let seq = 1;

  const capabilities: FFmpegCapabilities = {
    ffmpegAvailable: true,
    ffprobeAvailable: true,
    ffmpegVersion: 'ffmpeg 9.0.2',
    availableVideoEncoders: ['libx264'],
    hasLibass: true,
    hasKhmerFontSupport: true,
    hasRnnoiseModel: true,
    issues: [],
  };

  const services: PlatformServices = {
    fileSystem: {
      pickMediaFiles: vi.fn(async () => ok(['D:\\Footage\\prores_khmer.mov'])),
      pickExportSavePath: vi.fn(async () => ok(null)),
      pickTextSavePath: vi.fn(async () => ok('D:\\Exports\\speech_khmer.srt')),
      pickDenoisedSavePath: vi.fn(async () => ok('D:\\Exports\\speech_clean.mp4')),
      writeTextFile: vi.fn(async (outputPath) => ok(outputPath)),
      exists: vi.fn(async () => ok(true)),
      getFileStats: vi.fn(async () => ok({ sizeBytes: 1000, modifiedTimeMs: 1000 })),
      toPreviewUrl: vi.fn((localPath: string) => `http://asset.localhost/${encodeURIComponent(localPath)}`),
    },
    mediaProcessor: {
      checkCapabilities: vi.fn(async () => ok(capabilities)),
      probeMedia: vi.fn(
        async (sourcePath: string) => {
          const probe: MediaProbeResult = {
            path: sourcePath,
            fileSizeBytes: 5_000_000,
            modifiedTimeMs: 1_700_000_000,
            formatName: 'mov,mp4',
            durationMs: 4000,
            previewCompatibility: 'proxy-required',
            video: {
              codec: 'prores',
              width: 1920,
              height: 1080,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
          };
          return ok(probe);
        },
      ),
      generateThumbnail: vi.fn(async (req) =>
        ok({ outputPath: req.outputPath, width: 320, height: 180 }),
      ),
      generateProxy: vi.fn(async (req, onProgress) => {
        const progress: JobProgressEvent = {
          jobId: req.jobId,
          stage: 'proxying',
          percent: 65,
          processedMs: 2600,
          totalMs: 4000,
        };
        onProgress?.(progress);
        return ok({
          outputPath: req.outputPath,
          width: 1280,
          height: 720,
          codec: 'h264',
        });
      }),
      denoiseAudioPreview: vi.fn(async (req, onProgress) => {
        onProgress?.({
          jobId: req.jobId,
          stage: 'denoising',
          percent: 65,
          processedMs: 2600,
          totalMs: 4000,
        });
        return ok({
          outputPath: req.outputPath,
          engineUsed: req.options.engine,
          sampleRate: 48000,
          channels: 2,
          durationMs: 4000,
          warnings: [],
        });
      }),
      exportDenoisedMedia: vi.fn(async (req, onProgress) => {
        onProgress?.({
          jobId: req.jobId,
          stage: 'denoising',
          percent: 90,
          processedMs: 3600,
          totalMs: 4000,
        });
        return ok({
          outputPath: req.outputPath,
          fileSizeBytes: 312_000,
          durationMs: 4000,
          encoderUsed: 'copy+aac',
          usedHardwareFallback: false,
          verified: true as const,
        });
      }),
      cancelTask: vi.fn(async () => ok(undefined)),
    },
    projectStorage: {
      listProjects: vi.fn(async () => {
        const summaries: ProjectSummary[] = [...savedDocs.values()].map((doc) => ({
          id: doc.id,
          name: doc.name,
          location: `C:\\AppData\\${doc.id}.vfproj.json`,
          updatedAtIso: doc.updatedAtIso,
          hasRecovery: false,
        }));
        return ok(summaries);
      }),
      createProject: vi.fn(async (name: string) => {
        const doc = createEmptyProject({ id: toProjectId(`proj_${seq++}`), name });
        savedDocs.set(doc.id, doc);
        return ok(doc);
      }),
      loadProject: vi.fn(async (id) => {
        const found = savedDocs.get(id);
        return found ? ok(found) : err(createAppError('NOT_FOUND', 'Missing project'));
      }),
      saveProject: vi.fn(async (doc) => {
        savedDocs.set(doc.id, doc);
        return ok(undefined);
      }),
      saveAutosave: vi.fn(async () => ok(undefined)),
      loadRecovery: vi.fn(async () => ok(null)),
      clearRecovery: vi.fn(async () => ok(undefined)),
      renameProject: vi.fn(async (id, newName) => {
        const found = savedDocs.get(id);
        if (!found) return err(createAppError('NOT_FOUND', 'Missing project'));
        const updated = { ...found, name: newName };
        savedDocs.set(id, updated);
        return ok(updated);
      }),
      duplicateProject: vi.fn(async (id, newName) => {
        const found = savedDocs.get(id);
        if (!found) return err(createAppError('NOT_FOUND', 'Missing project'));
        const copy = { ...found, id: toProjectId(`proj_${seq++}`), name: newName };
        savedDocs.set(copy.id, copy);
        return ok(copy);
      }),
      deleteProject: vi.fn(async (id) => {
        savedDocs.delete(id);
        return ok(undefined);
      }),
    },
    renderService: {
      startExport: vi.fn(async () => err(createAppError('UNSUPPORTED_FORMAT', 'Stub'))),
      cancelExport: vi.fn(async () => ok(undefined)),
      verifyExportOutput: vi.fn(async () => err(createAppError('UNSUPPORTED_FORMAT', 'Stub'))),
    },
    aiService: {
      isAvailable: vi.fn(async () => ok(true)),
      checkCapabilities: vi.fn(async () =>
        ok({
          pythonAvailable: true,
          pythonVersion: '3.13.7',
          fasterWhisperAvailable: true,
          offlineTranslationAvailable: true,
          deepFilterNetAvailable: true,
          cudaAvailable: false,
          cachedModels: [],
          issues: [],
        }),
      ),
      generateSubtitles: vi.fn(async (req, onProgress) => {
        onProgress({
          jobId: req.jobId,
          stage: 'transcribing',
          percent: 70,
          processedMs: 2800,
          totalMs: 4000,
        });
        return ok({
          detectedLanguage: 'km',
          sourceLanguage: req.sourceLanguage,
          targetLanguage: req.targetLanguage,
          modelUsed: req.whisperModel,
          translationProvider: req.translationProvider,
          cues: [
            {
              id: 'cue_1',
              startMs: 0,
              endMs: 2200,
              text: 'សួស្តីអ្នកទាំងអស់គ្នា',
              translatedText: 'Hello everyone',
            },
          ],
          fullText: 'សួស្តីអ្នកទាំងអស់គ្នា',
          translatedFullText: 'Hello everyone',
          warnings: [],
        });
      }),
      cancelTask: vi.fn(async () => ok(undefined)),
    },
  };

  const resolveCacheDirs = vi.fn(async () =>
    ok({
      rootDir: 'D:\\Cache',
      thumbnailsDir: 'D:\\Cache\\thumbnails',
      proxiesDir: 'D:\\Cache\\proxies',
    }),
  );

  return { services, resolveCacheDirs };
}

describe('useEditorWorkspaceStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes capabilities, creates starter project, imports clip, and upgrades preview via proxy', async () => {
    const { services, resolveCacheDirs } = createMockPlatformSetup();
    const store = useEditorWorkspaceStore();

    await store.initialize(services, resolveCacheDirs);

    expect(store.isFfmpegReady).toBe(true);
    expect(store.isKhmerTypographyReady).toBe(true);
    expect(store.activeProject?.name).toBe('Untitled Project');

    await store.importMediaFiles();
    expect(store.activeProject?.assets).toHaveLength(1);
    const asset = store.activeProject?.assets[0];
    expect(asset?.previewCompatibility).toBe('proxy-required');
    expect(asset?.thumbnailPath).toContain('D:\\Cache\\thumbnails\\');
    // proxy-required clip must not resolve directly to original URL before proxy exists
    expect(store.selectedPreview?.previewUrl).toBeNull();

    // Duplicate selection on Windows drive/slash variation should be ignored cleanly
    vi.mocked(services.fileSystem.pickMediaFiles).mockResolvedValueOnce(
      ok(['d:/Footage/prores_khmer.mov']),
    );
    await store.importMediaFiles();
    expect(store.activeProject?.assets).toHaveLength(1);

    if (asset) {
      await store.generateProxyForAsset(asset.id);
    }

    expect(store.selectedPreview?.resolved?.source).toBe('proxy');
    expect(store.selectedPreview?.previewUrl).toContain('proxy.mp4');
    expect(services.projectStorage.saveAutosave).toHaveBeenCalled();
  });

  it('rejects audio conversion on video without audio stream and exports MP3 when audio exists', async () => {
    const { services, resolveCacheDirs } = createMockPlatformSetup();
    const store = useEditorWorkspaceStore();
    await store.initialize(services, resolveCacheDirs);

    const silentAssetId = toAssetId('asset_silent_1');
    const avAssetId = toAssetId('asset_av_1');

    if (store.activeProject) {
      store.activeProject = {
        ...store.activeProject,
        assets: [
          {
            id: silentAssetId,
            kind: 'video',
            name: 'silent.mp4',
            originalPath: 'D:\\Footage\\silent.mp4',
            fileSizeBytes: 1000,
            modifiedTimeMs: 1000,
            durationMs: 3000,
            previewCompatibility: 'native',
            status: 'ready',
            video: {
              codec: 'h264',
              width: 1280,
              height: 720,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
          },
          {
            id: avAssetId,
            kind: 'video',
            name: 'speech_khmer.mp4',
            originalPath: 'D:\\Footage\\speech_khmer.mp4',
            fileSizeBytes: 2000,
            modifiedTimeMs: 1000,
            durationMs: 4000,
            previewCompatibility: 'native',
            status: 'ready',
            video: {
              codec: 'h264',
              width: 1920,
              height: 1080,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
            audio: {
              codec: 'aac',
              sampleRate: 48000,
              channels: 2,
            },
          },
        ],
      };
    }

    const baseSettings = {
      ...createDefaultExportSettings(),
      format: 'mp3' as const,
    };

    const failRes = await store.exportMediaAsset({
      assetId: silentAssetId,
      outputPath: 'D:\\Exports\\silent.mp3',
      settings: baseSettings,
    });
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.error.code).toBe('UNSUPPORTED_FORMAT');
    }

    vi.mocked(services.renderService.startExport).mockImplementationOnce(async (req, onProgress) => {
      onProgress({
        jobId: req.jobId,
        stage: 'rendering',
        percent: 80,
        processedMs: 3200,
        totalMs: 4000,
      });
      return ok({
        outputPath: req.outputPath,
        fileSizeBytes: 96_000,
        durationMs: 4000,
        encoderUsed: 'libmp3lame',
        usedHardwareFallback: false,
        verified: true,
      });
    });

    const okRes = await store.exportMediaAsset({
      assetId: avAssetId,
      outputPath: 'D:\\Exports\\speech_khmer_audio.mp3',
      settings: baseSettings,
    });
    expect(okRes.ok).toBe(true);
    expect(store.lastExportResult?.encoderUsed).toBe('libmp3lame');
    expect(store.statusMessage).toContain('Audio saved & verified');
  });

  it('generates, edits, exports .srt subtitles, and passes burned-in cues into video export without saving API keys', async () => {
    const { services, resolveCacheDirs } = createMockPlatformSetup();
    const store = useEditorWorkspaceStore();
    await store.initialize(services, resolveCacheDirs);

    const avAssetId = toAssetId('asset_sub_video');
    if (store.activeProject) {
      store.activeProject = {
        ...store.activeProject,
        assets: [
          {
            id: avAssetId,
            kind: 'video',
            name: 'lesson_khmer.mp4',
            originalPath: 'D:\\Footage\\lesson_khmer.mp4',
            fileSizeBytes: 5000,
            modifiedTimeMs: 1000,
            durationMs: 4000,
            previewCompatibility: 'native',
            status: 'ready',
            video: {
              codec: 'h264',
              width: 1920,
              height: 1080,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
            audio: {
              codec: 'aac',
              sampleRate: 48000,
              channels: 2,
            },
          },
        ],
      };
    }

    const genRes = await store.generateSubtitlesForAsset({
      assetId: avAssetId,
      sourceLanguage: 'km',
      targetLanguage: 'en',
      whisperModel: 'small',
      translationProvider: 'gemini',
      geminiApiKey: 'AIza-secret-test-key',
    });
    expect(genRes.ok).toBe(true);
    expect(store.isAiSubtitleReady).toBe(true);
    expect(store.activeAssetSubtitles?.cues).toHaveLength(1);
    expect(JSON.stringify(store.activeProject)).not.toContain('AIza-secret-test-key');

    await store.updateSubtitleCueText({
      assetId: avAssetId,
      cueId: 'cue_1',
      field: 'translatedText',
      value: 'Welcome everyone',
    });
    expect(store.getAssetSubtitles(avAssetId)?.cues[0]?.translatedText).toBe('Welcome everyone');

    const srtRes = await store.exportSubtitleDocument({
      assetId: avAssetId,
      format: 'srt',
      displayMode: 'bilingual',
    });
    expect(srtRes).toEqual({ ok: true, value: 'D:\\Exports\\speech_khmer.srt' });
    expect(services.fileSystem.writeTextFile).toHaveBeenCalledWith(
      'D:\\Exports\\speech_khmer.srt',
      expect.stringContaining('Welcome everyone'),
    );

    vi.mocked(services.renderService.startExport).mockResolvedValueOnce(
      ok({
        outputPath: 'D:\\Exports\\lesson_subtitled.mp4',
        fileSizeBytes: 256_000,
        durationMs: 4000,
        encoderUsed: 'libx264',
        usedHardwareFallback: false,
        verified: true,
      }),
    );

    const exportRes = await store.exportMediaAsset({
      assetId: avAssetId,
      outputPath: 'D:\\Exports\\lesson_subtitled.mp4',
      settings: {
        ...createDefaultExportSettings(),
        format: 'mp4',
      },
      subtitleCues: store.getAssetSubtitles(avAssetId)?.cues ?? [],
      subtitleDisplayMode: 'bilingual',
    });
    expect(exportRes.ok).toBe(true);
    expect(services.renderService.startExport).toHaveBeenCalledWith(
      expect.objectContaining({
        subtitleDisplayMode: 'bilingual',
        subtitleCues: expect.arrayContaining([
          expect.objectContaining({ text: 'សួស្តីអ្នកទាំងអស់គ្នា', translatedText: 'Welcome everyone' }),
        ]),
      }),
      expect.any(Function),
    );
  });

  it('generates clean A/B preview, blocks source overwrite on clean export, and cleans up preview cache on asset removal', async () => {
    const { services, resolveCacheDirs } = createMockPlatformSetup();
    const store = useEditorWorkspaceStore();
    await store.initialize(services, resolveCacheDirs);

    const avAssetId = toAssetId('asset_clean_1');
    if (store.activeProject) {
      store.activeProject = {
        ...store.activeProject,
        assets: [
          {
            id: avAssetId,
            kind: 'video',
            name: 'noisy_vlog.mp4',
            originalPath: 'D:\\Clips\\noisy_vlog.mp4',
            fileSizeBytes: 5_000_000,
            modifiedTimeMs: 1_700_000_000,
            durationMs: 4000,
            previewCompatibility: 'native',
            status: 'ready',
            video: {
              codec: 'h264',
              width: 1280,
              height: 720,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
            audio: {
              codec: 'aac',
              sampleRate: 48000,
              channels: 2,
            },
          },
        ],
      };
    }

    store.openAudioStudio(avAssetId);
    expect(store.isAudioStudioOpen).toBe(true);
    expect(store.isRnnoiseReady).toBe(true);
    expect(store.isDeepFilterNetReady).toBe(true);

    const options = {
      engine: 'rnnoise' as const,
      strengthPercent: 80,
      reduceWindNoise: true,
      normalizeVolume: true,
      gainDb: 1.5,
      preserveSampleRate: true,
    };

    const previewRes = await store.generateCleanedAudioPreview({
      assetId: avAssetId,
      options,
    });
    expect(previewRes.ok).toBe(true);
    expect(store.getCleanedPreview(avAssetId)?.outputPath).toContain('audio-clean');
    expect(store.cleanedPreviewVersionByAsset[avAssetId]).toBe(1);

    // Must refuse overwriting original source file
    const overwriteRes = await store.exportCleanMediaCopy({
      assetId: avAssetId,
      outputPath: 'D:\\Clips\\noisy_vlog.mp4',
      options,
    });
    expect(overwriteRes.ok).toBe(false);
    if (!overwriteRes.ok) {
      expect(overwriteRes.error.code).toBe('PATH_SECURITY_ERROR');
    }

    const exportRes = await store.exportCleanMediaCopy({
      assetId: avAssetId,
      outputPath: 'D:\\Exports\\noisy_vlog_clean.mp4',
      options,
    });
    expect(exportRes.ok).toBe(true);
    expect(store.audioDenoiseExportResult?.verified).toBe(true);

    await store.removeAsset(avAssetId);
    expect(store.getCleanedPreview(avAssetId)).toBeNull();
  });
});
