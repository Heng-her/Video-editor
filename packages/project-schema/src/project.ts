import {
  createAppError,
  err,
  ok,
  toTrackId,
  type AppError,
  type ProjectId,
  type Result,
} from '@videoforge/shared';
import { z } from 'zod';
import { createDefaultExportSettings, ExportSettingsSchema } from './export.js';
import { MediaAssetSchema } from './media.js';
import { isoDatetimeSchema, projectIdSchema } from './schemas.js';
import { AssetSubtitleSetSchema } from './subtitle.js';
import { TimelineSchema } from './timeline.js';

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const PROJECT_FILE_EXTENSION = '.vfproj.json' as const;

export const ProjectDocumentSchema = z
  .object({
    schemaVersion: z.literal(PROJECT_SCHEMA_VERSION),
    id: projectIdSchema,
    name: z.string().trim().min(1).max(200),
    createdAtIso: isoDatetimeSchema,
    updatedAtIso: isoDatetimeSchema,
    assets: z.array(MediaAssetSchema),
    timeline: TimelineSchema,
    exportSettings: ExportSettingsSchema,
    subtitlesByAsset: z.record(z.string(), AssetSubtitleSetSchema).optional(),
  })
  .superRefine((project, ctx) => {
    const assetIds = new Set<string>();
    project.assets.forEach((asset, index) => {
      if (assetIds.has(asset.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['assets', index, 'id'],
          message: `Duplicate media asset ID "${asset.id}".`,
        });
      }
      assetIds.add(asset.id);
    });

    project.timeline.tracks.forEach((track, trackIndex) => {
      track.clips.forEach((clip, clipIndex) => {
        if (clip.assetId && !assetIds.has(clip.assetId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeline', 'tracks', trackIndex, 'clips', clipIndex, 'assetId'],
            message: `Clip "${clip.id}" references missing asset "${clip.assetId}".`,
          });
        }
      });
    });
  });

export type ProjectDocument = z.infer<typeof ProjectDocumentSchema>;

export interface CreateEmptyProjectInput {
  readonly id: ProjectId;
  readonly name: string;
  readonly width?: number;
  readonly height?: number;
  readonly frameRateNum?: number;
  readonly frameRateDen?: number;
  readonly nowIso?: string;
}

/** Creates a valid v1 ProjectDocument with one default video track and one audio track. */
export function createEmptyProject(input: CreateEmptyProjectInput): ProjectDocument {
  const timestamp = input.nowIso ?? new Date().toISOString();
  const candidate: z.input<typeof ProjectDocumentSchema> = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: input.id,
    name: input.name.trim(),
    createdAtIso: timestamp,
    updatedAtIso: timestamp,
    assets: [],
    timeline: {
      frameRateNum: input.frameRateNum ?? 30,
      frameRateDen: input.frameRateDen ?? 1,
      width: input.width ?? 1920,
      height: input.height ?? 1080,
      tracks: [
        {
          id: toTrackId('track_video_1'),
          kind: 'video',
          name: 'Video 1',
          order: 0,
          visible: true,
          locked: false,
          muted: false,
          volume: 1,
          clips: [],
        },
        {
          id: toTrackId('track_audio_1'),
          kind: 'audio',
          name: 'Audio 1',
          order: 1,
          visible: true,
          locked: false,
          muted: false,
          volume: 1,
          clips: [],
        },
      ],
    },
    exportSettings: createDefaultExportSettings(),
  };

  return ProjectDocumentSchema.parse(candidate);
}

/** Validates an untrusted project JSON object against the current schema version. */
export function parseProjectDocument(raw: unknown): Result<ProjectDocument, AppError> {
  const parsed = ProjectDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      createAppError('VALIDATION_ERROR', 'Project document failed schema validation.', {
        userMessage: 'The project file is invalid or corrupted.',
        recoverable: false,
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      }),
    );
  }
  return ok(parsed.data);
}

/**
 * Validates and migrates older project schema payloads into the current schema version.
 * Rejects unsupported future versions cleanly.
 */
export function migrateProjectDocument(raw: unknown): Result<ProjectDocument, AppError> {
  if (typeof raw !== 'object' || raw === null) {
    return err(
      createAppError('VALIDATION_ERROR', 'Project payload must be a JSON object.', {
        userMessage: 'The project file is not valid JSON.',
        recoverable: false,
      }),
    );
  }

  const versionCandidate = 'schemaVersion' in raw ? raw.schemaVersion : undefined;
  if (typeof versionCandidate !== 'number' || !Number.isInteger(versionCandidate)) {
    return err(
      createAppError('VALIDATION_ERROR', 'Missing or invalid project schemaVersion.', {
        userMessage: 'The project file is missing a valid version number.',
        recoverable: false,
      }),
    );
  }

  if (versionCandidate > PROJECT_SCHEMA_VERSION) {
    return err(
      createAppError(
        'UNSUPPORTED_FORMAT',
        `Unsupported project schemaVersion ${versionCandidate}; max supported is ${PROJECT_SCHEMA_VERSION}.`,
        {
          userMessage: 'This project was created with a newer version of VideoForge AI.',
          recoverable: false,
        },
      ),
    );
  }

  if (versionCandidate === PROJECT_SCHEMA_VERSION) {
    return parseProjectDocument(raw);
  }

  return err(
    createAppError('UNSUPPORTED_FORMAT', `No migration path for schemaVersion ${versionCandidate}.`, {
      userMessage: 'This project version is not supported.',
      recoverable: false,
    }),
  );
}
