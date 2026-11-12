import {
  createDefaultExportSettings,
  createEmptyProject,
  type MediaAsset,
  type ProjectDocument,
} from '@videoforge/project-schema';
import { ok, toAssetId, toJobId, toProjectId } from '@videoforge/shared';
import { describe, expect, it } from 'vitest';
import {
  AudioDenoiseOptionsSchema,
  buildPlainTextDocument,
  buildSrtDocument,
  evaluateExportResolution,
  findActiveSubtitleCue,
  isAudioExportFormat,
  mapFFmpegStderrToAppError,
  parseAICapabilities,
  parseAudioDenoisePreviewResult,
  parseExportVerificationResult,
  parseFFmpegCapabilities,
  parseJobProgressEvent,
  parseMediaProbeResult,
  parseSubtitleGenerationResult,
  resolveCueDisplayText,
  resolvePreviewSource,
  type FileSystemProvider,
  type MediaProcessor,
  type PlatformServices,
  type ProjectStorage,
  type RenderService,
} from './index.js';

describe('media-engine runtime contracts', () => {
  it('validates FFprobe and capability payloads and rejects traversal paths', () => {
    const validProbe = parseMediaProbeResult({
      path: 'D:\\Videos\\khmer_sample.mp4',
      fileSizeBytes: 2_048_000,
      modifiedTimeMs: 1_762_916_400_000,
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      durationMs: 12_000,
      previewCompatibility: 'native',
      video: {
        codec: 'h264',
        width: 1920,
        height: 1080,
        frameRateNum: 30,
        frameRateDen: 1,
        fps: 30,
        isVfr: false,
      },
    });
    expect(validProbe.ok).toBe(true);

    const traversalProbe = parseMediaProbeResult({
      path: '..\\..\\etc\\passwd',
      fileSizeBytes: 10,
      modifiedTimeMs: 10,
      formatName: 'mp4',
      durationMs: 1000,
      previewCompatibility: 'native',
    });
    expect(traversalProbe.ok).toBe(false);
    if (!traversalProbe.ok) {
      expect(traversalProbe.error.code).toBe('PATH_SECURITY_ERROR');
    }

    const caps = parseFFmpegCapabilities({
      ffmpegAvailable: true,
      ffprobeAvailable: true,
      ffmpegVersion: '7.1',
      availableVideoEncoders: ['libx264', 'h264_nvenc'],
      hasLibass: true,
      hasKhmerFontSupport: true,
      issues: [],
    });
    expect(caps.ok).toBe(true);

    const progress = parseJobProgressEvent({
      jobId: 'job_1',
      stage: 'rendering',
      percent: 45,
      processedMs: 4500,
      totalMs: 10000,
      fps: 58.2,
    });
    expect(progress.ok).toBe(true);
  });
});

describe('media-engine resolution and proxy helpers', () => {
  it('preserves source resolution by default and warns when upscaling to 4K', () => {
    const sourceSettings = createDefaultExportSettings();
    const matched = evaluateExportResolution({
      settings: sourceSettings,
      sourceWidth: 1280,
      sourceHeight: 720,
    });
    expect(matched).toEqual({
      targetWidth: 1280,
      targetHeight: 720,
      isUpscaled: false,
    });

    const upscaled = evaluateExportResolution({
      settings: { ...sourceSettings, resolutionPreset: '2160p' },
      sourceWidth: 1920,
      sourceHeight: 1080,
    });
    expect(upscaled.targetWidth).toBe(3840);
    expect(upscaled.targetHeight).toBe(2160);
    expect(upscaled.isUpscaled).toBe(true);
    expect(upscaled.warning).toContain('exceeds source resolution');

    // Vertical 9:16 1080x1920 at 1080p preserves orientation without upscaling
    const vertical = evaluateExportResolution({
      settings: { ...sourceSettings, resolutionPreset: '1080p' },
      sourceWidth: 1080,
      sourceHeight: 1920,
    });
    expect(vertical).toEqual({
      targetWidth: 1080,
      targetHeight: 1920,
      isUpscaled: false,
    });
  });

  it('resolves proxy before original and blocks preview when proxy is required but missing', () => {
    const baseAsset: Pick<
      MediaAsset,
      'status' | 'originalPath' | 'previewCompatibility' | 'proxy'
    > = {
      status: 'ready',
      originalPath: 'D:\\Media\\raw.mov',
      previewCompatibility: 'proxy-required',
    };

    expect(resolvePreviewSource(baseAsset)).toBeNull();
    expect(
      resolvePreviewSource({
        ...baseAsset,
        proxy: {
          path: 'D:\\Project\\.videoforge-cache\\proxies\\asset_1.mp4',
          width: 1280,
          height: 720,
          codec: 'h264',
          generatedAtIso: '2026-11-12T03:00:00.000Z',
        },
      }),
    ).toEqual({
      path: 'D:\\Project\\.videoforge-cache\\proxies\\asset_1.mp4',
      source: 'proxy',
    });

    expect(
      resolvePreviewSource({
        ...baseAsset,
        previewCompatibility: 'native',
      }),
    ).toEqual({
      path: 'D:\\Media\\raw.mov',
      source: 'original',
    });
  });

  it('maps FFmpeg stderr messages to user-friendly AppErrors', () => {
    const nvencErr = mapFFmpegStderrToAppError('[h264_nvenc] Cannot load nvcuda.dll');
    expect(nvencErr.code).toBe('FFMPEG_EXECUTION_FAILED');
    expect(nvencErr.userMessage).toContain('libx264');

    const libassErr = mapFFmpegStderrToAppError("No such filter: 'ass'");
    expect(libassErr.code).toBe('UNSUPPORTED_FORMAT');
    expect(libassErr.userMessage).toContain('libass');
  });
});

describe('PlatformServices interface contract', () => {
  it('supports clean dependency injection with mock platform adapters', async () => {
    const sampleProject: ProjectDocument = createEmptyProject({
      id: toProjectId('proj_contract'),
      name: 'Contract Test',
      nowIso: '2026-11-12T03:00:00.000Z',
    });

    const fileSystem: FileSystemProvider = {
      async pickMediaFiles() {
        return ok(['D:\\Videos\\clip.mp4']);
      },
      async pickExportSavePath() {
        return ok('D:\\Exports\\out.mp4');
      },
      async exists() {
        return ok(true);
      },
      async getFileStats() {
        return ok({ sizeBytes: 1024, modifiedTimeMs: 1000 });
      },
      toPreviewUrl(localPath) {
        return `asset://localhost/${encodeURIComponent(localPath)}`;
      },
    };

    const mediaProcessor: MediaProcessor = {
      async checkCapabilities() {
        return ok({
          ffmpegAvailable: true,
          ffprobeAvailable: true,
          availableVideoEncoders: ['libx264'],
          hasLibass: true,
          hasKhmerFontSupport: true,
          hasRnnoiseModel: true,
          issues: [],
        });
      },
      async probeMedia(sourcePath) {
        return ok({
          path: sourcePath,
          fileSizeBytes: 1024,
          modifiedTimeMs: 1000,
          formatName: 'mp4',
          durationMs: 5000,
          previewCompatibility: 'native',
        });
      },
      async generateThumbnail(req) {
        return ok({ outputPath: req.outputPath, width: 320, height: 180 });
      },
      async generateProxy(req) {
        return ok({ outputPath: req.outputPath, width: 1280, height: 720, codec: 'h264' });
      },
      async cancelTask() {
        return ok(undefined);
      },
    };

    const renderService: RenderService = {
      async startExport(req, onProgress) {
        onProgress({
          jobId: req.jobId,
          stage: 'rendering',
          percent: 100,
          processedMs: 5000,
          totalMs: 5000,
        });
        return ok({
          outputPath: req.outputPath,
          fileSizeBytes: 2048,
          durationMs: 5000,
          encoderUsed: 'libx264',
          usedHardwareFallback: false,
          verified: true,
        });
      },
      async cancelExport() {
        return ok(undefined);
      },
      async verifyExportOutput(outputPath) {
        return ok({
          outputPath,
          fileSizeBytes: 2048,
          durationMs: 5000,
          encoderUsed: 'libx264',
          usedHardwareFallback: false,
          verified: true,
        });
      },
    };

    const projectStorage: ProjectStorage = {
      async listProjects() {
        return ok([]);
      },
      async createProject() {
        return ok(sampleProject);
      },
      async loadProject() {
        return ok(sampleProject);
      },
      async saveProject() {
        return ok(undefined);
      },
      async saveAutosave() {
        return ok(undefined);
      },
      async loadRecovery() {
        return ok(null);
      },
      async clearRecovery() {
        return ok(undefined);
      },
      async renameProject(_id, newName) {
        return ok({ ...sampleProject, name: newName });
      },
      async duplicateProject(_id, newName) {
        return ok({ ...sampleProject, id: toProjectId('proj_copy'), name: newName });
      },
      async deleteProject() {
        return ok(undefined);
      },
    };

    const services: PlatformServices = {
      fileSystem,
      mediaProcessor,
      renderService,
      projectStorage,
    };

    const picked = await services.fileSystem.pickMediaFiles();
    expect(picked.ok).toBe(true);
    const probe = await services.mediaProcessor.probeMedia('D:\\Videos\\clip.mp4');
    expect(probe.ok).toBe(true);
    const exportRes = await services.renderService.startExport(
      {
        jobId: toJobId('job_export_1'),
        project: sampleProject,
        outputPath: 'D:\\Exports\\out.mp4',
      },
      () => {},
    );
    expect(exportRes.ok).toBe(true);
    expect(toAssetId('a1')).toBe('a1');

    expect(isAudioExportFormat('mp3')).toBe(true);
    expect(isAudioExportFormat('wav')).toBe(true);
    expect(isAudioExportFormat('m4a')).toBe(true);
    expect(isAudioExportFormat('mp4')).toBe(false);

    const verifiedPayload = parseExportVerificationResult({
      outputPath: 'D:\\Exports\\out.mp3',
      fileSizeBytes: 128_000,
      durationMs: 4_000,
      encoderUsed: 'libmp3lame',
      usedHardwareFallback: false,
      verified: true,
    });
    expect(verifiedPayload.ok).toBe(true);

    const invalidPayload = parseExportVerificationResult({
      outputPath: 'D:\\Exports\\out.mp3',
      fileSizeBytes: 0,
      durationMs: 4_000,
      encoderUsed: 'libmp3lame',
      usedHardwareFallback: false,
      verified: false,
    });
    expect(invalidPayload.ok).toBe(false);
  });

  it('validates AI subtitle contracts and formats Khmer/English SRT, TXT, and active cues', () => {
    const aiCaps = parseAICapabilities({
      pythonAvailable: true,
      pythonVersion: '3.13.7',
      fasterWhisperAvailable: true,
      offlineTranslationAvailable: true,
      cudaAvailable: false,
      modelCacheDir: 'C:\\Users\\demo\\.cache\\videoforge-ai',
      cachedModels: ['nllb-200-distilled-600M-ct2-int8'],
      issues: [],
    });
    expect(aiCaps.ok).toBe(true);

    const parsedSub = parseSubtitleGenerationResult({
      detectedLanguage: 'km',
      sourceLanguage: 'km',
      targetLanguage: 'en',
      modelUsed: 'small',
      translationProvider: 'offline-nllb',
      cues: [
        {
          id: 'cue_1',
          startMs: 500,
          endMs: 2450,
          text: 'សួស្តីអ្នកទាំងអស់គ្នា',
          translatedText: 'Hello everyone',
        },
        {
          id: 'cue_2',
          startMs: 2500,
          endMs: 4200,
          text: 'វីដេអូហ្វច អេអាយ',
          translatedText: 'VideoForge AI',
        },
      ],
      fullText: 'សួស្តីអ្នកទាំងអស់គ្នា\nវីដេអូហ្វច អេអាយ',
      translatedFullText: 'Hello everyone\nVideoForge AI',
      warnings: [],
    });
    expect(parsedSub.ok).toBe(true);
    if (!parsedSub.ok) return;

    const srtBilingual = buildSrtDocument(parsedSub.value.cues, 'bilingual');
    expect(srtBilingual).toContain('00:00:00,500 --> 00:00:02,450');
    expect(srtBilingual).toContain('សួស្តីអ្នកទាំងអស់គ្នា\nHello everyone');

    const txtTranslated = buildPlainTextDocument(parsedSub.value.cues, 'translated');
    expect(txtTranslated).toBe('Hello everyone\nVideoForge AI');

    const active = findActiveSubtitleCue(parsedSub.value.cues, 1200);
    expect(active?.id).toBe('cue_1');
    expect(active ? resolveCueDisplayText(active, 'bilingual') : '').toContain('Hello everyone');
    expect(findActiveSubtitleCue(parsedSub.value.cues, 2460)).toBeNull();
  });

  it('validates audio denoise options and preview result contracts', () => {
    const parsedOpts = AudioDenoiseOptionsSchema.safeParse({
      engine: 'deepfilternet',
      strengthPercent: 80,
      reduceWindNoise: true,
      normalizeVolume: true,
      gainDb: 2.5,
      preserveSampleRate: true,
    });
    expect(parsedOpts.success).toBe(true);

    const invalidGain = AudioDenoiseOptionsSchema.safeParse({
      engine: 'rnnoise',
      gainDb: 25,
    });
    expect(invalidGain.success).toBe(false);

    const parsedPreview = parseAudioDenoisePreviewResult({
      outputPath: 'C:\\Cache\\audio-clean\\a1.clean.wav',
      engineUsed: 'rnnoise',
      sampleRate: 48000,
      channels: 2,
      durationMs: 3500,
      warnings: [],
    });
    expect(parsedPreview.ok).toBe(true);

    const badPathPreview = parseAudioDenoisePreviewResult({
      outputPath: '../escape.wav',
      engineUsed: 'rnnoise',
      sampleRate: 48000,
      channels: 2,
      durationMs: 3500,
    });
    expect(badPathPreview.ok).toBe(false);
  });
});

