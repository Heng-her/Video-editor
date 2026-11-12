import { z } from 'zod';
import {
  assetIdSchema,
  isoDatetimeSchema,
  nonNegativeIntMsSchema,
  safeLocalPathSchema,
} from './schemas.js';

export const MediaKindSchema = z.enum(['video', 'audio', 'image']);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const PreviewCompatibilitySchema = z.enum([
  'native',
  'proxy-recommended',
  'proxy-required',
]);
export type PreviewCompatibility = z.infer<typeof PreviewCompatibilitySchema>;

export const AssetStatusSchema = z.enum(['ready', 'missing', 'proxying', 'error']);
export type AssetStatus = z.infer<typeof AssetStatusSchema>;

export const MediaVideoMetadataSchema = z.object({
  codec: z.string().trim().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  frameRateNum: z.number().int().positive(),
  frameRateDen: z.number().int().positive(),
  fps: z.number().finite().positive(),
  isVfr: z.boolean(),
  pixelFormat: z.string().trim().min(1).optional(),
  colorSpace: z.string().trim().min(1).optional(),
  bitRate: z.number().int().positive().optional(),
});
export type MediaVideoMetadata = z.infer<typeof MediaVideoMetadataSchema>;

export const MediaAudioMetadataSchema = z.object({
  codec: z.string().trim().min(1),
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive(),
  bitRate: z.number().int().positive().optional(),
});
export type MediaAudioMetadata = z.infer<typeof MediaAudioMetadataSchema>;

export const MediaProxySchema = z.object({
  path: safeLocalPathSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  codec: z.string().trim().min(1),
  generatedAtIso: isoDatetimeSchema,
});
export type MediaProxy = z.infer<typeof MediaProxySchema>;

export const MediaAssetSchema = z
  .object({
    id: assetIdSchema,
    kind: MediaKindSchema,
    name: z.string().trim().min(1),
    originalPath: safeLocalPathSchema,
    fileSizeBytes: z.number().int().nonnegative(),
    modifiedTimeMs: nonNegativeIntMsSchema,
    durationMs: nonNegativeIntMsSchema,
    previewCompatibility: PreviewCompatibilitySchema,
    status: AssetStatusSchema,
    thumbnailPath: safeLocalPathSchema.optional(),
    proxy: MediaProxySchema.optional(),
    video: MediaVideoMetadataSchema.optional(),
    audio: MediaAudioMetadataSchema.optional(),
    errorMessage: z.string().trim().min(1).optional(),
  })
  .superRefine((asset, ctx) => {
    if (asset.kind === 'video') {
      if (!asset.video) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['video'],
          message: 'Video asset must include video metadata.',
        });
      }
      if (asset.durationMs <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['durationMs'],
          message: 'Video asset durationMs must be greater than 0.',
        });
      }
    }

    if (asset.kind === 'audio') {
      if (!asset.audio) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['audio'],
          message: 'Audio asset must include audio metadata.',
        });
      }
      if (asset.durationMs <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['durationMs'],
          message: 'Audio asset durationMs must be greater than 0.',
        });
      }
    }
  });
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

