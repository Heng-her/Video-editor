import {
  hasPathTraversal,
  toAssetId,
  toClipId,
  toProjectId,
  toTrackId,
  type Brand,
} from '@videoforge/shared';
import { z } from 'zod';

function createBrandedIdSchema<T extends Brand<string, string>>(
  caster: (raw: string) => T,
  label: string,
): z.ZodType<T, z.ZodTypeDef, string> {
  return z
    .string()
    .trim()
    .min(1, `${label} must be a non-empty string`)
    .transform((value) => caster(value));
}

export const projectIdSchema = createBrandedIdSchema(toProjectId, 'ProjectId');
export const assetIdSchema = createBrandedIdSchema(toAssetId, 'AssetId');
export const trackIdSchema = createBrandedIdSchema(toTrackId, 'TrackId');
export const clipIdSchema = createBrandedIdSchema(toClipId, 'ClipId');

export const nonNegativeIntMsSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const positiveIntMsSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const safeLocalPathSchema = z
  .string()
  .trim()
  .min(1, 'Path must not be empty')
  .refine((value) => !hasPathTraversal(value), {
    message: 'Path must not contain traversal segments or null bytes',
  });

export const isoDatetimeSchema = z.string().datetime({ offset: true });

