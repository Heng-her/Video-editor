// @vitest-environment happy-dom
import { createEmptyProject } from '@videoforge/project-schema';
import { mount } from '@vue/test-utils';
import { ok, toAssetId, toProjectId } from '@videoforge/shared';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';
import MediaLibraryPanel from './MediaLibraryPanel.vue';
import VideoPreviewPanel from './VideoPreviewPanel.vue';

describe('Desktop Workspace Vue Components', () => {
  beforeEach(() => {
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
});

