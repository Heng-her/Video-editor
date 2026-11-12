import { toAssetId, toProjectId } from '@videoforge/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockState.invoke,
  convertFileSrc: vi.fn((path: string) => `http://asset.localhost/${encodeURIComponent(path)}`),
  Channel: class {},
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

import { TauriProjectStorage } from '../index.js';

describe('TauriProjectStorage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates and saves a validated empty v1 project document', async () => {
    mockState.invoke.mockResolvedValueOnce(undefined);
    const storage = new TauriProjectStorage();

    const created = await storage.createProject('  Khmer Documentary  ');
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.value.name).toBe('Khmer Documentary');
      expect(created.value.schemaVersion).toBe(1);
      expect(mockState.invoke).toHaveBeenCalledWith(
        'save_project_json',
        expect.objectContaining({
          projectId: created.value.id,
        }),
      );
    }
  });

  it('reconciles asset availability and re-authorizes existing local media on loadProject', async () => {
    const projectId = toProjectId('proj_reconcile_1');
    const existingPath = 'D:\\Media\\clip_present.mp4';
    const missingPath = 'D:\\Media\\clip_deleted.mp4';
    const thumbPath = 'D:\\Cache\\thumbnails\\a1.jpg';

    mockState.invoke.mockImplementation(async (command, args) => {
      if (command === 'load_project_json') {
        return {
          schemaVersion: 1,
          id: projectId,
          name: 'Saved Cut',
          createdAtIso: '2026-11-12T00:00:00Z',
          updatedAtIso: '2026-11-12T00:00:00Z',
          assets: [
            {
              id: toAssetId('asset_1'),
              kind: 'video',
              name: 'clip_present.mp4',
              originalPath: existingPath,
              fileSizeBytes: 1024,
              modifiedTimeMs: 1000,
              durationMs: 5000,
              previewCompatibility: 'native',
              status: 'ready',
              thumbnailPath: thumbPath,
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
            {
              id: toAssetId('asset_2'),
              kind: 'video',
              name: 'clip_deleted.mp4',
              originalPath: missingPath,
              fileSizeBytes: 2048,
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
          ],
          timeline: {
            frameRateNum: 30,
            frameRateDen: 1,
            width: 1920,
            height: 1080,
            tracks: [],
          },
          exportSettings: {},
        };
      }

      if (command === 'file_exists') {
        const path = args?.path;
        return path === existingPath;
      }

      if (command === 'authorize_media_paths') {
        return args?.paths ?? [];
      }

      return null;
    });

    const storage = new TauriProjectStorage();
    const loaded = await storage.loadProject(projectId);

    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.value.assets[0]?.status).toBe('ready');
      expect(loaded.value.assets[0]?.thumbnailPath).toBeUndefined();
      expect(loaded.value.assets[1]?.status).toBe('missing');
      expect(mockState.invoke).toHaveBeenCalledWith('authorize_media_paths', {
        paths: [existingPath],
      });
    }
  });
});

