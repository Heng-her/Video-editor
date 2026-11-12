import type {
  FFmpegCapabilities,
  JobProgressEvent,
  MediaProbeResult,
  PlatformServices,
  ProjectSummary,
} from '@videoforge/media-engine';
import { createEmptyProject, type ProjectDocument } from '@videoforge/project-schema';
import { err, ok, createAppError, toProjectId } from '@videoforge/shared';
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
    issues: [],
  };

  const services: PlatformServices = {
    fileSystem: {
      pickMediaFiles: vi.fn(async () => ok(['D:\\Footage\\prores_khmer.mov'])),
      pickExportSavePath: vi.fn(async () => ok(null)),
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
});
