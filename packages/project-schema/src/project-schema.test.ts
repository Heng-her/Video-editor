import { toAssetId, toClipId, toProjectId, toTrackId } from '@videoforge/shared';
import { describe, expect, it } from 'vitest';
import {
  createDefaultExportSettings,
  createEmptyProject,
  ExportSettingsSchema,
  migrateProjectDocument,
  parseProjectDocument,
  PROJECT_SCHEMA_VERSION,
} from './index.js';

describe('project-schema', () => {
  it('creates a valid empty v1 project with default tracks and source-preserving export settings', () => {
    const project = createEmptyProject({
      id: toProjectId('proj_001'),
      name: 'Khmer Promo Cut',
      nowIso: '2026-11-12T03:00:00.000Z',
    });

    expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(project.timeline.tracks).toHaveLength(2);
    expect(project.exportSettings).toEqual({
      format: 'mp4',
      videoEncoder: 'libx264',
      allowHardwareFallback: true,
      resolutionPreset: 'source',
      preserveSourceFps: true,
      crf: 18,
      audioBitrateKbps: 192,
    });

    const reparsed = parseProjectDocument(project);
    expect(reparsed.ok).toBe(true);
  });

  it('validates media assets and timeline clip constraints', () => {
    const project = createEmptyProject({
      id: toProjectId('proj_002'),
      name: 'Two Clip Project',
      nowIso: '2026-11-12T03:00:00.000Z',
    });

    const assetId = toAssetId('asset_1');
    const videoTrack = project.timeline.tracks[0];
    expect(videoTrack).toBeDefined();

    const populated = {
      ...project,
      assets: [
        {
          id: assetId,
          kind: 'video' as const,
          name: 'interview.mp4',
          originalPath: 'D:\\Media\\interview.mp4',
          fileSizeBytes: 10_485_760,
          modifiedTimeMs: 1_762_916_400_000,
          durationMs: 15_000,
          previewCompatibility: 'native' as const,
          status: 'ready' as const,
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
      timeline: {
        ...project.timeline,
        tracks: [
          {
            ...videoTrack!,
            clips: [
              {
                id: toClipId('clip_1'),
                trackId: videoTrack!.id,
                assetId,
                kind: 'video' as const,
                name: 'Part 1',
                timelineStartMs: 0,
                durationMs: 5000,
                sourceInMs: 0,
                sourceOutMs: 5000,
                speed: 1,
                volume: 1,
                muted: false,
              },
              {
                id: toClipId('clip_2'),
                trackId: videoTrack!.id,
                assetId,
                kind: 'video' as const,
                name: 'Part 2',
                timelineStartMs: 5000,
                durationMs: 4000,
                sourceInMs: 6000,
                sourceOutMs: 10000,
                speed: 1,
                volume: 1,
                muted: false,
              },
            ],
          },
          project.timeline.tracks[1]!,
        ],
      },
    };

    const result = parseProjectDocument(populated);
    expect(result.ok).toBe(true);
  });

  it('rejects overlapping clips, dangling asset references, and path traversal', () => {
    const project = createEmptyProject({
      id: toProjectId('proj_003'),
      name: 'Invalid Project',
      nowIso: '2026-11-12T03:00:00.000Z',
    });

    const trackId = toTrackId('track_video_1');
    const bad = {
      ...project,
      assets: [
        {
          id: 'asset_bad',
          kind: 'video',
          name: 'bad.mp4',
          originalPath: '../outside/bad.mp4',
          fileSizeBytes: 100,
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
        },
      ],
      timeline: {
        ...project.timeline,
        tracks: [
          {
            ...project.timeline.tracks[0]!,
            clips: [
              {
                id: 'clip_a',
                trackId,
                assetId: 'missing_asset',
                kind: 'video',
                name: 'A',
                timelineStartMs: 0,
                durationMs: 3000,
                sourceInMs: 0,
                sourceOutMs: 3000,
              },
              {
                id: 'clip_b',
                trackId,
                assetId: 'asset_bad',
                kind: 'video',
                name: 'B',
                timelineStartMs: 2500,
                durationMs: 2000,
                sourceInMs: 0,
                sourceOutMs: 2000,
              },
            ],
          },
        ],
      },
    };

    const result = parseProjectDocument(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('VALIDATION_ERROR');
      const rawIssues = result.error.details?.issues;
      expect(Array.isArray(rawIssues)).toBe(true);
      const paths = Array.isArray(rawIssues)
        ? rawIssues.map((issue) =>
            typeof issue === 'object' && issue !== null && 'path' in issue
              ? String(issue.path)
              : '',
          )
        : [];
      expect(paths).toContain('assets.0.originalPath');
      expect(paths).toContain('timeline.tracks.0.clips.0.assetId');
      expect(paths).toContain('timeline.tracks.0.clips.1.timelineStartMs');
    }
  });

  it('requires custom dimensions or targetFps when presets override source defaults', () => {
    expect(createDefaultExportSettings().videoEncoder).toBe('libx264');

    const badCustom = ExportSettingsSchema.safeParse({
      resolutionPreset: 'custom',
      customWidth: 1921, // odd width invalid for yuv420p
    });
    expect(badCustom.success).toBe(false);

    const badFps = ExportSettingsSchema.safeParse({
      preserveSourceFps: false,
    });
    expect(badFps.success).toBe(false);
  });

  it('rejects unsupported future schema versions during migration', () => {
    const project = createEmptyProject({
      id: toProjectId('proj_004'),
      name: 'Future',
      nowIso: '2026-11-12T03:00:00.000Z',
    });

    const future = migrateProjectDocument({ ...project, schemaVersion: 99 });
    expect(future.ok).toBe(false);
    if (!future.ok) {
      expect(future.error.code).toBe('UNSUPPORTED_FORMAT');
    }
  });
});
