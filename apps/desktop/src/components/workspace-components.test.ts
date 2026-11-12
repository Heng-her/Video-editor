// @vitest-environment happy-dom
import { createEmptyProject } from '@videoforge/project-schema';
import { mount } from '@vue/test-utils';
import { ok, toAssetId, toProjectId } from '@videoforge/shared';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockTauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `http://asset.localhost/${encodeURIComponent(path)}`),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockTauri.invoke,
  convertFileSrc: mockTauri.convertFileSrc,
  Channel: class {},
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

import { KHMER_TYPOGRAPHY_FIXTURES } from '../fixtures/khmer-typography-fixtures.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';
import AudioNoiseStudioDialog from './AudioNoiseStudioDialog.vue';
import ExportDialog from './ExportDialog.vue';
import KhmerPrototypeDialog from './KhmerPrototypeDialog.vue';
import MediaLibraryPanel from './MediaLibraryPanel.vue';
import SubtitleGeneratorDialog from './SubtitleGeneratorDialog.vue';
import TopToolbar from './TopToolbar.vue';
import VideoPreviewPanel from './VideoPreviewPanel.vue';

describe('Desktop Workspace Vue Components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  it('shows empty state in MediaLibraryPanel and requires confirmation before removing an asset', async () => {
    const store = useEditorWorkspaceStore();
    const project = createEmptyProject({
      id: toProjectId('proj_ui_1'),
      name: 'UI Test Project',
    });
    store.activeProject = project;
    store.capabilities = {
      ffmpegAvailable: true,
      ffprobeAvailable: true,
      availableVideoEncoders: ['libx264'],
      hasLibass: true,
      hasKhmerFontSupport: true,
      hasRnnoiseModel: true,
      issues: [],
    };
    const importSpy = vi.spyOn(store, 'importMediaFiles').mockResolvedValue();
    const removeSpy = vi.spyOn(store, 'removeAsset').mockResolvedValue();

    const wrapper = mount(MediaLibraryPanel);
    expect(wrapper.text()).toContain('No Media Imported');
    await wrapper.get('button[class*="bg-indigo-600"]').trigger('click');
    expect(importSpy).toHaveBeenCalledTimes(1);

    const assetId = toAssetId('asset_ui_1');
    store.activeProject = {
      ...project,
      assets: [
        {
          id: assetId,
          kind: 'video',
          name: 'khmer_clip.mp4',
          originalPath: 'D:\\Clips\\khmer_clip.mp4',
          fileSizeBytes: 2048,
          modifiedTimeMs: 1000,
          durationMs: 5000,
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
        },
      ],
    };
    await wrapper.vm.$nextTick();

    const removeBtn = wrapper.findAll('button').find((b) => b.text() === 'Remove');
    expect(removeBtn).toBeDefined();
    await removeBtn?.trigger('click');
    expect(removeSpy).not.toHaveBeenCalled();

    const confirmBtn = wrapper.findAll('button').find((b) => b.text() === 'Confirm');
    expect(confirmBtn).toBeDefined();
    await confirmBtn?.trigger('click');
    expect(removeSpy).toHaveBeenCalledWith(assetId);
  });

  it('prompts for proxy on proxy-required video and renders HTML5 video player once proxy exists', async () => {
    const store = useEditorWorkspaceStore();
    await store.initialize(
      {
        fileSystem: {
          pickMediaFiles: vi.fn(async () => ok([])),
          pickExportSavePath: vi.fn(async () => ok(null)),
          exists: vi.fn(async () => ok(true)),
          getFileStats: vi.fn(async () => ok({ sizeBytes: 10, modifiedTimeMs: 10 })),
          toPreviewUrl: (p: string) => `http://asset.localhost/${encodeURIComponent(p)}`,
        },
        mediaProcessor: {
          checkCapabilities: vi.fn(async () =>
            ok({
              ffmpegAvailable: true,
              ffprobeAvailable: true,
              availableVideoEncoders: ['libx264'],
              hasLibass: true,
              hasKhmerFontSupport: true,
              hasRnnoiseModel: true,
              issues: [],
            }),
          ),
          probeMedia: vi.fn(),
          generateThumbnail: vi.fn(),
          generateProxy: vi.fn(),
          cancelTask: vi.fn(async () => ok(undefined)),
        },
        projectStorage: {
          listProjects: vi.fn(async () => ok([])),
          createProject: vi.fn(async (name: string) =>
            ok(createEmptyProject({ id: toProjectId('proj_p1'), name })),
          ),
          loadProject: vi.fn(),
          saveProject: vi.fn(async () => ok(undefined)),
          saveAutosave: vi.fn(async () => ok(undefined)),
          loadRecovery: vi.fn(async () => ok(null)),
          clearRecovery: vi.fn(async () => ok(undefined)),
          renameProject: vi.fn(),
          duplicateProject: vi.fn(),
          deleteProject: vi.fn(async () => ok(undefined)),
        },
        renderService: {
          startExport: vi.fn(),
          cancelExport: vi.fn(),
          verifyExportOutput: vi.fn(),
        },
      },
      async () => ok({ rootDir: 'D:\\Cache', thumbnailsDir: 'D:\\Cache\\t', proxiesDir: 'D:\\Cache\\p' }),
    );

    const assetId = toAssetId('asset_prores_1');
    if (store.activeProject) {
      store.activeProject = {
        ...store.activeProject,
        assets: [
          {
            id: assetId,
            kind: 'video',
            name: 'camera_raw.mov',
            originalPath: 'D:\\Clips\\camera_raw.mov',
            fileSizeBytes: 50000,
            modifiedTimeMs: 1000,
            durationMs: 6000,
            previewCompatibility: 'proxy-required',
            status: 'ready',
            video: {
              codec: 'prores',
              width: 1920,
              height: 1080,
              frameRateNum: 30,
              frameRateDen: 1,
              fps: 30,
              isVfr: false,
            },
          },
        ],
      };
    }
    store.selectAsset(assetId);

    const preview = mount(VideoPreviewPanel);
    expect(preview.text()).toContain('Preview Proxy Recommended / Required');
    expect(preview.find('video').exists()).toBe(false);

    if (store.activeProject && store.activeProject.assets[0]) {
      store.activeProject = {
        ...store.activeProject,
        assets: [
          {
            ...store.activeProject.assets[0],
            proxy: {
              path: 'D:\\Cache\\p\\asset_prores_1.proxy.mp4',
              width: 1280,
              height: 720,
              codec: 'h264',
              generatedAtIso: '2026-11-12T00:00:00Z',
            },
          },
        ],
      };
    }
    await preview.vm.$nextTick();

    const videoEl = preview.find('video');
    expect(videoEl.exists()).toBe(true);
    expect(videoEl.attributes('src')).toContain('asset_prores_1.proxy.mp4');
    expect(preview.text()).toContain('Stream: Proxy MP4');
  });

  it('switches real Khmer fixtures and renders side-by-side PNG preview in KhmerPrototypeDialog', async () => {
    const store = useEditorWorkspaceStore();
    store.cacheDirs = {
      rootDir: 'D:\\Cache',
      thumbnailsDir: 'D:\\Cache\\thumbnails',
      proxiesDir: 'D:\\Cache\\proxies',
    };
    store.capabilities = {
      ffmpegAvailable: true,
      ffprobeAvailable: true,
      availableVideoEncoders: ['libx264'],
      hasLibass: true,
      hasKhmerFontSupport: true,
      hasRnnoiseModel: true,
      issues: [],
    };
    store.openKhmerLab(true);

    mockTauri.invoke.mockResolvedValueOnce({
      outputPath: 'D:\\Cache\\prototypes\\khmer_frame.png',
      width: 1280,
      height: 720,
      fileSizeBytes: 24_500,
      fontDirUsed: 'D:\\Fonts',
      assScript: '[Script Info]\nStyle: KhmerDefault,Noto Sans Khmer',
    });

    const dialog = mount(KhmerPrototypeDialog);
    expect(dialog.text()).toContain('Browser Preview');
    expect(dialog.text()).toContain(KHMER_TYPOGRAPHY_FIXTURES[0]?.text.split('\n')[0] ?? '');

    const secondFixtureBtn = dialog
      .findAll('button')
      .find((btn) => btn.text() === KHMER_TYPOGRAPHY_FIXTURES[1]?.label);
    expect(secondFixtureBtn).toBeDefined();
    await secondFixtureBtn?.trigger('click');
    expect(dialog.text()).toContain('VideoForge AI (Desktop v1.0)');

    const renderBtn = dialog
      .findAll('button')
      .find((btn) => btn.text().includes('Render PNG Frame'));
    expect(renderBtn).toBeDefined();
    await renderBtn?.trigger('click');
    await vi.waitFor(() => {
      expect(dialog.find('img').exists()).toBe(true);
    });
    expect(dialog.find('img').attributes('src')).toContain('khmer_frame.png');
  });

  it('shows To Audio action on assets with audio and renders MP3/WAV/AAC/FLAC/M4A options in ExportDialog', async () => {
    const store = useEditorWorkspaceStore();
    const project = createEmptyProject({
      id: toProjectId('proj_exp_ui'),
      name: 'Export UI Project',
    });
    const assetId = toAssetId('asset_av_ui');
    store.activeProject = {
      ...project,
      assets: [
        {
          id: assetId,
          kind: 'video',
          name: 'interview_khmer.mp4',
          originalPath: 'D:\\Clips\\interview_khmer.mp4',
          fileSizeBytes: 8_192,
          modifiedTimeMs: 1000,
          durationMs: 8000,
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

    const libWrapper = mount(MediaLibraryPanel);
    const toAudioBtn = libWrapper.findAll('button').find((b) => b.text() === 'To Audio');
    expect(toAudioBtn).toBeDefined();
    await toAudioBtn?.trigger('click');

    expect(store.isExportDialogOpen).toBe(true);
    expect(store.exportDialogMode).toBe('audio');

    const dialogWrapper = mount(ExportDialog);
    expect(dialogWrapper.text()).toContain('Convert / Extract Audio');
    expect(dialogWrapper.text()).toContain('MP3');
    expect(dialogWrapper.text()).toContain('WAV');
    expect(dialogWrapper.text()).toContain('AAC');
    expect(dialogWrapper.text()).toContain('FLAC');
    expect(dialogWrapper.text()).toContain('M4A');

    // Switching to Video mode with 1080p preset on 720p source should display upscale warning
    const videoModeBtn = dialogWrapper.findAll('button').find((b) => b.text() === 'Export Video');
    await videoModeBtn?.trigger('click');
    await dialogWrapper.findAll('select')[1]?.setValue('1080p');
    expect(dialogWrapper.text()).toContain('exceeds source resolution');
  });

  it('opens SubtitleGeneratorDialog from To Text / Sub, renders bilingual subtitles, and wires burn-in export', async () => {
    const store = useEditorWorkspaceStore();
    const project = createEmptyProject({
      id: toProjectId('proj_sub_ui'),
      name: 'Subtitle UI Project',
    });
    const assetId = toAssetId('asset_sub_ui');
    store.aiCapabilities = {
      pythonAvailable: true,
      pythonVersion: '3.13.7',
      fasterWhisperAvailable: true,
      offlineTranslationAvailable: true,
      deepFilterNetAvailable: true,
      cudaAvailable: false,
      cachedModels: [],
      issues: [],
    };
    store.activeProject = {
      ...project,
      assets: [
        {
          id: assetId,
          kind: 'video',
          name: 'khmer_vlog.mp4',
          originalPath: 'D:\\Clips\\khmer_vlog.mp4',
          fileSizeBytes: 8_192,
          modifiedTimeMs: 1000,
          durationMs: 6000,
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
      subtitlesByAsset: {
        [assetId]: {
          assetId,
          detectedLanguage: 'km',
          sourceLanguage: 'auto',
          targetLanguage: 'en',
          modelUsed: 'small',
          translationProvider: 'offline-nllb',
          generatedAtIso: new Date().toISOString(),
          cues: [
            {
              id: 'cue_1',
              startMs: 0,
              endMs: 2500,
              text: 'សួស្តីមិត្តភក្តិ',
              translatedText: 'Hello friends',
            },
          ],
        },
      },
    };
    store.selectAsset(assetId);

    const previewWrapper = mount(VideoPreviewPanel);
    expect(previewWrapper.text()).toContain('សួស្តីមិត្តភក្តិ');
    expect(previewWrapper.text()).toContain('Hello friends');

    const libWrapper = mount(MediaLibraryPanel);
    const subBtn = libWrapper.findAll('button').find((b) => b.text().includes('Subtitles (1)'));
    expect(subBtn).toBeDefined();
    await subBtn?.trigger('click');
    expect(store.isSubtitleDialogOpen).toBe(true);

    const subDialog = mount(SubtitleGeneratorDialog);
    expect(subDialog.text()).toContain('Video / Audio to Text');
    expect(subDialog.text()).toContain('Save .SRT');
    expect(subDialog.text()).toContain('Burn Subtitles into Export Video');

    const burnBtn = subDialog
      .findAll('button')
      .find((b) => b.text() === 'Burn Subtitles into Export Video');
    await burnBtn?.trigger('click');

    expect(store.isSubtitleDialogOpen).toBe(false);
    expect(store.isExportDialogOpen).toBe(true);
    expect(store.exportPreferBurnSubtitles).toBe(true);

    const exportDialog = mount(ExportDialog);
    expect(exportDialog.text()).toContain('Burn Subtitles into Video');
    expect(exportDialog.text()).toContain('1 cue(s) ready');
  });

  it('opens AudioNoiseStudioDialog from Clean Audio / Noise Studio and toggles Original vs Clean A/B preview', async () => {
    const store = useEditorWorkspaceStore();
    const project = createEmptyProject({
      id: toProjectId('proj_dn_ui'),
      name: 'Denoise UI Project',
    });
    const assetId = toAssetId('asset_dn_ui');

    store.capabilities = {
      ffmpegAvailable: true,
      ffprobeAvailable: true,
      availableVideoEncoders: ['libx264'],
      hasLibass: true,
      hasKhmerFontSupport: true,
      hasRnnoiseModel: true,
      issues: [],
    };
    store.aiCapabilities = {
      pythonAvailable: true,
      pythonVersion: '3.13.7',
      fasterWhisperAvailable: true,
      offlineTranslationAvailable: true,
      deepFilterNetAvailable: true,
      cudaAvailable: false,
      cachedModels: [],
      issues: [],
    };
    store.cacheDirs = {
      rootDir: 'C:\\Cache',
      thumbnailsDir: 'C:\\Cache\\thumbnails',
      proxiesDir: 'C:\\Cache\\proxies',
      audioCleanDir: 'C:\\Cache\\audio-clean',
    };
    store.activeProject = {
      ...project,
      assets: [
        {
          id: assetId,
          kind: 'video',
          name: 'cafe_interview.mp4',
          originalPath: 'D:\\Clips\\cafe_interview.mp4',
          fileSizeBytes: 8_192,
          modifiedTimeMs: 1000,
          durationMs: 5000,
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

    const toolbar = mount(TopToolbar);
    expect(toolbar.text()).toContain('Noise Studio');

    const libWrapper = mount(MediaLibraryPanel);
    const cleanBtn = libWrapper.findAll('button').find((b) => b.text() === 'Clean Audio');
    expect(cleanBtn).toBeDefined();
    await cleanBtn?.trigger('click');
    expect(store.isAudioStudioOpen).toBe(true);

    const previewSpy = vi.spyOn(store, 'generateCleanedAudioPreview').mockResolvedValueOnce(
      ok({
        outputPath: 'C:\\Cache\\audio-clean\\asset_dn_ui.clean.wav',
        engineUsed: 'rnnoise',
        sampleRate: 48000,
        channels: 2,
        durationMs: 5000,
        warnings: [],
      }),
    );

    const dialog = mount(AudioNoiseStudioDialog);
    expect(dialog.text()).toContain('Audio Noise Reduction Studio');
    expect(dialog.text()).toContain('RNNoise AI');
    expect(dialog.text()).toContain('DeepFilterNet3 AI');
    expect(dialog.text()).toContain('FFmpeg FFT');

    const previewBtn = dialog
      .findAll('button')
      .find((b) => b.text().includes('Preview Clean Audio'));
    await previewBtn?.trigger('click');
    expect(previewSpy).toHaveBeenCalledTimes(1);

    // Populate cleaned result into store to inspect A/B controls and Cleaned (B) active state
    store.cleanedAudioPreviewByAsset = {
      [assetId]: {
        outputPath: 'C:\\Cache\\audio-clean\\asset_dn_ui.clean.wav',
        engineUsed: 'rnnoise',
        sampleRate: 48000,
        channels: 2,
        durationMs: 5000,
        warnings: [],
      },
    };
    await dialog.vm.$nextTick();

    expect(dialog.text()).toContain('48000 Hz · 2 ch');
    expect(dialog.text()).toContain('Active Ear: Cleaned (B)');

    const origBtn = dialog.findAll('button').find((b) => b.text() === 'Original (A)');
    await origBtn?.trigger('click');
    expect(dialog.text()).toContain('Active Ear: Original (A)');

    const pickSpy = vi
      .spyOn(store, 'pickDenoisedDestination')
      .mockResolvedValueOnce(ok('D:\\Exports\\cafe_interview_clean.mp4'));
    const exportSpy = vi.spyOn(store, 'exportCleanMediaCopy').mockResolvedValueOnce(
      ok({
        outputPath: 'D:\\Exports\\cafe_interview_clean.mp4',
        fileSizeBytes: 512_000,
        durationMs: 5000,
        encoderUsed: 'copy+aac',
        usedHardwareFallback: false,
        verified: true,
      }),
    );

    const saveBtn = dialog.findAll('button').find((b) => b.text() === 'Save Clean Copy...');
    await saveBtn?.trigger('click');
    expect(pickSpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId,
        outputPath: 'D:\\Exports\\cafe_interview_clean.mp4',
      }),
    );
  });
});

